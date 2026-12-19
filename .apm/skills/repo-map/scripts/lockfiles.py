"""Resolved dependency versions from lockfiles, for repo-map.

Standard library only. The manifest says what range is allowed ("^15.2.2"); the lockfile
says what is really installed ("15.5.20"). Documentation lookups should use the installed
version. Supported: pnpm-lock.yaml, package-lock.json, yarn.lock (v1 and berry), bun.lock,
uv.lock, poetry.lock, Pipfile.lock, Cargo.lock, go.mod (already exact), Gemfile.lock,
composer.lock. A lockfile is looked for in the area's folder, then in each parent folder.
"""
from __future__ import annotations

import json
import re
from pathlib import Path, PurePosixPath

LOCKS = ["pnpm-lock.yaml", "package-lock.json", "yarn.lock", "bun.lock", "uv.lock", "poetry.lock",
         "Pipfile.lock", "Cargo.lock", "go.mod", "Gemfile.lock", "composer.lock"]


def _norm_py(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def _pnpm(text: str, importer: str) -> dict[str, str]:
    out, in_imp, in_this, cur_dep = {}, False, False, None
    for line in text.splitlines():
        if not line.strip():
            continue
        ind = len(line) - len(line.lstrip())
        s = line.strip()
        if ind == 0:
            in_imp, in_this = s == "importers:", False
            continue
        if not in_imp:
            continue
        if ind == 2:
            key = s.rstrip(":").strip("'\"")
            cur_dep = None
            in_this = key == importer
            continue
        if not in_this:
            continue
        if ind == 6 and s.endswith(":"):
            cur_dep = s.rstrip(":").strip("'\"")
        elif ind == 8 and cur_dep and s.startswith("version:"):
            out[cur_dep] = re.sub(r"\(.*$", "", s.split(":", 1)[1].strip().strip("'\""))
    return out


def _yarn(text: str, specs: dict[str, str]) -> dict[str, str]:
    by_key: dict[str, str] = {}
    keys: list[str] = []
    for line in text.splitlines():
        if line and not line.startswith((" ", "#")) and line.rstrip().endswith(":"):
            keys = [k.strip().strip('"') for k in line.rstrip(":").split(",")]
        elif keys and (m := re.match(r'\s+version:?\s+"?([^"\s]+)"?', line)):
            for k in keys:
                by_key[re.sub(r"@npm:", "@", k)] = m.group(1)
            keys = []
    return {n: by_key[f"{n}@{s}"] for n, s in specs.items() if f"{n}@{s}" in by_key}


def _toml_packages(text: str) -> dict[str, str]:
    out = {}
    for block in re.split(r"^\[\[package\]\]\s*$", text, flags=re.M)[1:]:
        n = re.search(r'^name\s*=\s*"([^"]+)"', block, re.M)
        v = re.search(r'^version\s*=\s*"([^"]+)"', block, re.M)
        if n and v:
            out.setdefault(_norm_py(n.group(1)), v.group(1))
    return out


def resolve(root: Path, area_path: str, deps: dict[str, str], files: set[str]) -> tuple[str | None, dict[str, str]]:
    """(lockfile path, {dependency: installed version}) for the direct dependencies of one area."""
    d = PurePosixPath(area_path)
    while True:
        for name in LOCKS:
            rel = str(d / name) if str(d) != "." else name
            if rel in files:
                found = _read(root, rel, area_path, str(d), deps)
                if found:
                    return rel, found
        if str(d) in (".", ""):
            return None, {}
        d = d.parent


def _read(root: Path, rel: str, area: str, lock_dir: str, deps: dict[str, str]) -> dict[str, str]:
    try:
        text = (root / rel).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return {}
    name = PurePosixPath(rel).name
    importer = "." if area == lock_dir else str(PurePosixPath(area).relative_to(lock_dir) if lock_dir != "." else area)
    found: dict[str, str] = {}
    try:
        if name == "pnpm-lock.yaml":
            found = _pnpm(text, importer)
        elif name == "package-lock.json":
            pk = json.loads(text).get("packages", {})
            for n in deps:
                for key in (f"{importer}/node_modules/{n}", f"node_modules/{n}"):
                    if key in pk and pk[key].get("version"):
                        found[n] = pk[key]["version"]
                        break
        elif name == "yarn.lock":
            found = _yarn(text, {n: s for n, s in deps.items() if isinstance(s, str)})
        elif name == "bun.lock":
            for n in deps:
                m = re.search(rf'"{re.escape(n)}":\s*\[\s*"{re.escape(n)}@([^"]+)"', text)
                if m:
                    found[n] = m.group(1)
        elif name in ("uv.lock", "poetry.lock", "Cargo.lock"):
            pk = _toml_packages(text)
            for n in deps:
                key = _norm_py(re.match(r"[\w.\-]+", n).group(0)) if re.match(r"[\w.\-]+", n) else n
                if key in pk:
                    found[n] = pk[key]
        elif name == "Pipfile.lock":
            data = json.loads(text)
            pk = {_norm_py(k): v.get("version", "").lstrip("=") for sec in ("default", "develop") for k, v in data.get(sec, {}).items()}
            for n in deps:
                key = _norm_py(re.match(r"[\w.\-]+", n).group(0))
                if pk.get(key):
                    found[n] = pk[key]
        elif name == "go.mod":
            for m in re.finditer(r"^\s*(?:require\s+)?([\w./-]+)\s+(v[\w.\-+]+)", text, re.M):
                if m.group(1) in deps:
                    found[m.group(1)] = m.group(2)
        elif name == "Gemfile.lock":
            for m in re.finditer(r"^    ([\w.-]+) \(([^)]+)\)$", text, re.M):
                if m.group(1) in deps:
                    found[m.group(1)] = m.group(2)
        elif name == "composer.lock":
            data = json.loads(text)
            for p in data.get("packages", []) + data.get("packages-dev", []):
                if p.get("name") in deps:
                    found[p["name"]] = p.get("version")
    except (ValueError, AttributeError):
        return {}
    # "pytest>=9.2" / "uvicorn[standard]" → the bare package name
    return {(re.match(r"[\w.@/-]+", n) or re.match(r".*", n)).group(0): v for n, v in found.items() if n in deps}
