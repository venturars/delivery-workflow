#!/usr/bin/env python3
"""Collect reliable facts about a repository for the repo-map skill.

Standard library only (Python 3.11+). Usage:
    survey.py <repo-root> [--out PATH] [--quiet]
    survey.py <repo-root> --query keys | file <path> | imports <path> | callers <name>
                                 | routes | areas | entries | conventions | schema [table] | checks

Language-neutral core:
  files, languages, areas (one per manifest: package.json, pyproject.toml, go.mod, ...),
  entry points taken from what the manifests run, routes found by their shape,
  framework conventions from assets/conventions.json, wiring candidates (files that
  import the most project files), a unified per-file index and a name-matched caller list.
Language readers fill the index: Python (AST), JavaScript/TypeScript (text reader with
import resolution), Universal Ctags when installed (100+ languages), else a basic
pattern fallback. SQL migrations and Prisma schemas are replayed into one table picture
(columns, unique constraints, RLS, policies). Lockfiles give the installed versions.
Checks: server actions and routes with no auth guard found, and files a dependency
normally needs that are missing. Everything is read from the files; callers, routes and
checks are matched by shape and name, so treat them as leads to read, not proof.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from collections import Counter, defaultdict
from pathlib import Path, PurePosixPath

sys.path.insert(0, str(Path(__file__).resolve().parent))
import checks  # noqa: E402
import graph  # noqa: E402
import lang_ctags  # noqa: E402
import lang_js  # noqa: E402
import lang_python  # noqa: E402
import lang_sql  # noqa: E402
import lockfiles  # noqa: E402

SKILL_DIR = Path(__file__).resolve().parent.parent
SKIP_DIRS = {
    ".git", ".hg", ".svn", "node_modules", ".venv", "venv", "env", "__pycache__", ".mypy_cache",
    ".pytest_cache", ".ruff_cache", ".tox", "dist", "build", ".next", ".nuxt", ".svelte-kit",
    ".turbo", ".vercel", "out", "target", ".idea", ".vscode", ".repo-map", "coverage",
    ".ipynb_checkpoints", "site-packages", ".pnpm-store", "vendor", ".gradle", ".dart_tool",
}
LANG_BY_EXT = {
    ".py": "Python", ".ipynb": "Jupyter", ".js": "JavaScript", ".mjs": "JavaScript", ".cjs": "JavaScript",
    ".jsx": "JavaScript", ".ts": "TypeScript", ".tsx": "TypeScript", ".mts": "TypeScript", ".cts": "TypeScript",
    ".go": "Go", ".rs": "Rust", ".java": "Java", ".kt": "Kotlin", ".kts": "Kotlin", ".rb": "Ruby",
    ".php": "PHP", ".cs": "C#", ".swift": "Swift", ".c": "C", ".h": "C", ".cpp": "C++", ".cc": "C++",
    ".hpp": "C++", ".scala": "Scala", ".ex": "Elixir", ".exs": "Elixir", ".dart": "Dart", ".lua": "Lua",
    ".sh": "Shell", ".bash": "Shell", ".zsh": "Shell", ".sql": "SQL", ".prisma": "Prisma",
    ".graphql": "GraphQL", ".gql": "GraphQL", ".proto": "Protobuf", ".html": "HTML", ".css": "CSS",
    ".scss": "CSS", ".vue": "Vue", ".svelte": "Svelte", ".astro": "Astro", ".md": "Markdown",
    ".mdx": "Markdown", ".yaml": "YAML", ".yml": "YAML", ".toml": "TOML", ".json": "JSON",
}
NON_CODE = {"Markdown", "YAML", "TOML", "JSON", "HTML", "CSS", "Jupyter"}
SCHEMA_LANGS = {"SQL", "Prisma", "GraphQL", "Protobuf"}
DEDICATED = {"Python", "JavaScript", "TypeScript"}
AREA_MANIFESTS = {
    "package.json", "pyproject.toml", "setup.py", "go.mod", "Cargo.toml", "pom.xml", "build.gradle",
    "build.gradle.kts", "Gemfile", "composer.json", "mix.exs", "pubspec.yaml", "deno.json",
}
OTHER_MANIFESTS = {
    "requirements.txt", "Pipfile", "uv.lock", "poetry.lock", "pnpm-lock.yaml", "yarn.lock",
    "package-lock.json", "bun.lockb", "pnpm-workspace.yaml", "Makefile", "justfile", "Dockerfile",
    "docker-compose.yml", "docker-compose.yaml", "compose.yaml", "compose.yml", ".importlinter",
    "tsconfig.json", "jsconfig.json", "turbo.json", "nx.json", "Procfile",
}
ENTRY_NAMES = {
    "__main__.py", "main.py", "cli.py", "app.py", "manage.py", "wsgi.py", "asgi.py", "server.py",
    "main.js", "main.ts", "server.js", "server.ts", "app.js", "app.ts", "main.go", "main.rs", "Program.cs",
}
FALLBACK_DEFS = [
    re.compile(r"^\s*(?:export\s+)?(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:def|fn|func|function|sub|proc)\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)"),
    re.compile(r"^\s*(?:export\s+)?(?:pub\s+|public\s+|private\s+|protected\s+|abstract\s+|final\s+|static\s+|sealed\s+|data\s+|open\s+)*(?:class|struct|interface|trait|enum|module|object|record|type)\s+([A-Za-z_]\w*)"),
]
SCHEMA_DEFS = [
    re.compile(r"^\s*(model|enum|type|input|interface|view|message|service)\s+([A-Za-z_]\w*)\s*(?:\{|=|$)"),
    re.compile(r"^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(TABLE|TYPE|VIEW|FUNCTION|INDEX|POLICY|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:[\w\"]+\.)?[\"`]?([\w]+)", re.I),
]
ROUTE_CALL = re.compile(
    r"(?:^|[^\w$])(@?[A-Za-z_$][\w$.]*)\.(get|post|put|patch|delete|del|all|options|head|use|route|param|"
    r"handle|handlefunc|any|api_route|websocket)\s*\(\s*([\"'`])([^\"'`]*)\3\s*,?\s*(.*)$", re.I)
COMMON_NAMES = {
    "main", "init", "index", "data", "name", "value", "result", "error", "errors", "config", "options",
    "props", "state", "default", "handler", "router", "app", "server", "client", "request", "response",
    "next", "test", "type", "types", "item", "items", "list", "get", "set", "run", "start", "stop", "self",
}
IDENT = re.compile(r"[A-Za-z_$][\w$]*")
TEST_RE = re.compile(r"(^|/)(tests?|__tests__|e2e)/|[._-](test|spec)\.[a-z]+$|(^|/)test_[^/]+\.py$|_test\.(go|py|rb)$")


# ------------------------------------------------------------------ helpers ---

def git(root: Path, *args: str) -> str | None:
    try:
        return subprocess.run(["git", *args], cwd=root, capture_output=True, text=True, check=True).stdout.strip()
    except (subprocess.CalledProcessError, FileNotFoundError):
        return None


def list_files(root: Path) -> list[str]:
    """Tracked + untracked-but-not-ignored files when it is a git repo, else a filtered walk."""
    out = None
    try:
        out = subprocess.run(["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
                             cwd=root, capture_output=True, check=True).stdout.decode()
    except (subprocess.CalledProcessError, FileNotFoundError):
        pass
    paths = [p for p in out.split("\0") if p] if out is not None else [
        p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file()]
    return sorted(p for p in paths if not (set(PurePosixPath(p).parts) & SKIP_DIRS) and (root / p).is_file())


def count_lines(path: Path) -> int:
    try:
        with path.open("rb") as fh:
            return sum(1 for _ in fh)
    except OSError:
        return 0


def read_text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def lang_of(rel: str) -> str | None:
    name = PurePosixPath(rel).name
    if name == "Dockerfile" or name.startswith("Dockerfile."):
        return "Docker"
    return LANG_BY_EXT.get(PurePosixPath(rel).suffix.lower())


# ---------------------------------------------------------------- manifests ---

def read_manifest(root: Path, rel: str) -> dict:
    path = root / rel
    info: dict = {"path": rel}
    name = path.name
    try:
        if name == "pyproject.toml":
            import tomllib
            data = tomllib.loads(path.read_text())
            proj = data.get("project", {}) or data.get("tool", {}).get("poetry", {})
            info.update(name=proj.get("name"), runtime=proj.get("requires-python"),
                        dependencies=proj.get("dependencies", []), scripts=proj.get("scripts", {}))
            groups = data.get("dependency-groups") or proj.get("optional-dependencies") or {}
            if groups:
                info["dev_dependencies"] = groups
        elif name in ("package.json", "deno.json"):
            data = json.loads(path.read_text())
            for key in ("name", "main", "module", "bin", "type", "scripts", "workspaces", "dependencies",
                        "devDependencies", "engines"):
                if key in data:
                    info[key] = data[key]
        elif name == "requirements.txt":
            info["dependencies"] = [l.strip() for l in path.read_text().splitlines()
                                    if l.strip() and not l.startswith(("#", "-"))]
        elif name == "pnpm-workspace.yaml":
            info["packages"] = re.findall(r"^\s*-\s*[\"']?([^\"'#\n]+)", path.read_text(), re.M)
        elif name == "go.mod":
            text = path.read_text()
            m = re.search(r"^module\s+(\S+)", text, re.M)
            info["name"] = m.group(1) if m else None
            info["dependencies"] = re.findall(r"^\s+([\w./-]+)\s+v[\w.\-+]+", text, re.M)
        elif name == "Cargo.toml":
            import tomllib
            data = tomllib.loads(path.read_text())
            info["name"] = data.get("package", {}).get("name")
            info["dependencies"] = list((data.get("dependencies") or {}).keys())
        elif name in ("Makefile", "justfile"):
            info["targets"] = re.findall(r"^([A-Za-z][\w.-]*)\s*:(?!=)", path.read_text(), re.M)[:40]
        elif name == "Procfile":
            info["scripts"] = dict(re.findall(r"^([\w-]+):\s*(.+)$", path.read_text(), re.M))
        elif name.startswith("Dockerfile"):
            info["run"] = re.findall(r"^\s*(?:CMD|ENTRYPOINT)\s+(.+)$", path.read_text(), re.M)
    except Exception as exc:  # report, never crash the survey
        info["error"] = f"{type(exc).__name__}: {exc}"
    return info


def find_areas(manifests: list[dict]) -> list[dict]:
    areas = []
    for m in manifests:
        p = PurePosixPath(m["path"])
        if p.name in AREA_MANIFESTS:
            d = str(p.parent)
            if any(a["path"] == d for a in areas):
                continue
            deps = m.get("dependencies") or {}
            areas.append({
                "path": d, "manifest": m["path"], "name": m.get("name"),
                "scripts": m.get("scripts") or {},
                "dependencies": deps if isinstance(deps, dict) else {d_: "" for d_ in deps},
                "dev_dependencies": m.get("devDependencies") or m.get("dev_dependencies") or {},
            })
    return sorted(areas, key=lambda a: (a["path"] != ".", a["path"]))


def area_of(rel: str, areas: list[dict]) -> str:
    """The deepest area folder that contains the file ('.' is the repo root)."""
    inside = [a["path"] for a in areas if a["path"] != "." and rel.startswith(a["path"] + "/")]
    return max(inside, key=len) if inside else "."


# ------------------------------------------------------------- entry points ---

def entries_from_scripts(areas: list[dict], files: set[str], manifests: list[dict]) -> list[dict]:
    """Files that the project itself says it runs: manifest scripts, main/bin, Procfile, Dockerfile."""
    out: list[dict] = []

    def add(path: str, why: str) -> None:
        if path in files and not any(e["path"] == path for e in out):
            out.append({"path": path, "why": why})

    def candidates(base: str, token: str) -> list[str]:
        token = token.strip("\"'").lstrip("./") if not token.startswith("../") else token
        rel = str(PurePosixPath(base) / token) if base != "." else token
        rel = lang_js._norm(rel)
        cands = [rel]
        stem, dot, ext = rel.rpartition(".")
        if dot:
            cands += [f"{stem}.{e}" for e in ("ts", "tsx", "mts", "py", "go", "rs")]
            # built output → source: dist/server.js → src/server.ts
            for built in ("dist/", "build/", "out/", "lib/"):
                if built in rel:
                    src = rel.replace(built, "src/", 1)
                    s_stem = src.rpartition(".")[0]
                    cands += [src] + [f"{s_stem}.{e}" for e in ("ts", "tsx", "mts")]
        else:
            cands += [f"{rel}{e}" for e in (".ts", ".js", ".py", ".go")] + [f"{rel}/index.ts", f"{rel}/index.js", f"{rel}/main.go"]
        return cands

    for a in areas:
        base = a["path"]
        for sname, cmd in (a.get("scripts") or {}).items():
            if not isinstance(cmd, str):
                continue
            if ":" in cmd and re.fullmatch(r"[\w.]+:[\w.]+", cmd.strip()):  # python entry point pkg.mod:func
                mod = cmd.split(":")[0].replace(".", "/")
                for f in files:
                    if f.endswith(f"{mod}.py") or f.endswith(f"{mod}/__init__.py"):
                        add(f, f"{a['manifest']} script {sname}: {cmd}")
                continue
            for token in re.findall(r"[\w@./\\-]+\.(?:[cm]?[jt]sx?|py|go|rs|rb|php)\b|(?<=\s)(?:src|app|cmd|server)/[\w./-]+", " " + cmd):
                for c in candidates(base, token):
                    if c in files:
                        add(c, f"{a['manifest']} script \"{sname}\": {cmd}")
                        break
    for m in manifests:
        base = str(PurePosixPath(m["path"]).parent)
        for key in ("main", "module"):
            if isinstance(m.get(key), str):
                for c in candidates(base, m[key]):
                    if c in files:
                        add(c, f"{m['path']} {key}: {m[key]}")
                        break
        bins = m.get("bin")
        for b in (bins.values() if isinstance(bins, dict) else [bins] if isinstance(bins, str) else []):
            for c in candidates(base, b):
                if c in files:
                    add(c, f"{m['path']} bin: {b}")
                    break
        for line in m.get("run", []) + list((m.get("scripts") or {}).values() if PurePosixPath(m["path"]).name == "Procfile" else []):
            for token in re.findall(r"[\w./-]+\.(?:[cm]?[jt]s|py|go|rb)\b", line):
                for c in candidates(base, token):
                    if c in files:
                        add(c, f"{m['path']}: {line.strip()[:80]}")
                        break
    return out


# ------------------------------------------------------------------ routes ---

def find_routes(root: Path, code_files: list[str], index: dict) -> tuple[list[dict], list[dict]]:
    """HTTP-style routes found by shape: receiver.method("/path", ..., handler)."""
    routes, mounts = [], []
    for rel in code_files:
        lines = read_text(root / rel).splitlines()
        for i, line in enumerate(lines, 1):
            m = ROUTE_CALL.search(line)
            if not m:
                continue
            recv, method, _, path, rest = m.groups()
            method_l = method.lower()
            if method_l == "param":
                if not re.search(r"router|app|route", recv, re.I):
                    continue
            elif not path.startswith("/"):
                continue
            if method_l in ("get", "head", "options", "use", "all", "param", "handle", "handlefunc", "any", "route"):
                if re.search(r"(headers|params|searchParams|query|cookies|map|cache|store|config|env|session|storage|redis|axios|fetch|http\.client|client|api|request|req|res)$",
                             recv.split(".")[-1], re.I) and not re.search(r"router|app|route|server|mux|blueprint|api_router", recv, re.I):
                    continue
            if not rest.strip() or rest.strip() in ("(", "{"):
                rest = " ".join(l.strip() for l in lines[i: i + 4])
            inline = re.search(r"(async\s*)?\([^()]*\)\s*(:\s*[\w<>\[\]|, ]+)?\s*=>|\b[A-Za-z_$][\w$]*\s*=>|\bfunction\b|\blambda\b|\bfunc\s*\(", rest)
            named_part = rest[: inline.start()] if inline else re.split(r"\)\s*;?\s*$", rest)[0]
            handlers = [h for h in IDENT.findall(named_part) if h not in ("async", "await", "function", "new")]
            if inline:
                handlers.append("(inline function)")
            if recv.startswith("@"):  # decorator: the handler is the next def
                nxt = next((l for l in lines[i: i + 6] if re.match(r"\s*(async\s+)?def\s+\w+", l)), "")
                dm = re.search(r"def\s+(\w+)", nxt)
                handlers = [dm.group(1)] if dm else []
            entry = {"method": method.upper() if method_l not in ("use", "route", "param", "handle", "handlefunc", "any", "api_route")
                     else method_l, "path": path, "receiver": recv.lstrip("@"),
                     "handler": handlers[-1] if handlers else None, "middleware": handlers[:-1][:4],
                     "ref": f"{rel}:{i}"}
            if method_l == "use":
                mounts.append(entry)
            else:
                routes.append(entry)
    # resolve router mounts: app.use("/api/x", xRouter) where xRouter is defined in another file.
    # prefix[file] = URL prefix every route declared in that file gets (nested mounts resolved in passes)
    prefix: dict[str, str] = {}
    targets = []
    for mt in mounts:
        src = mt["ref"].rsplit(":", 1)[0]
        name = mt.get("handler")
        target = None
        for imp in index.get(src, {}).get("imports", []):
            if name and name in imp.get("names", []) and imp.get("resolves_to"):
                via = imp["resolves_to"]
                target = lang_js._exports(index, via, name) or via if index.get(via, {}).get("barrel") else via
                break
        if target and target != src:
            mt["target"] = target
            targets.append((src, target, mt["path"]))
    for _ in range(4):
        for src, target, path in targets:
            prefix[target] = prefix.get(src, "").rstrip("/") + path.rstrip("/")
    for r in routes:
        rf = r["ref"].rsplit(":", 1)[0]
        if rf in prefix and r["method"] != "param":
            r["full_path"] = (prefix[rf] + ("" if r["path"] == "/" else r["path"])) or "/"
    return routes, mounts


def file_route_url(rel: str) -> str | None:
    """URL for file-based routing (app/, pages/, src/routes/)."""
    p = PurePosixPath(rel)
    parts = list(p.parts)
    for marker in ("app", "pages", "routes"):
        if marker in parts:
            segs = parts[len(parts) - parts[::-1].index(marker):]
            break
    else:
        return None
    last = PurePosixPath(segs[-1]).stem if segs else ""
    segs = segs[:-1]
    if last not in ("page", "route", "index", "+page", "+server", "+page.server") and "pages" in parts:
        segs.append(last)
    segs = [s for s in segs if not (s.startswith("(") and s.endswith(")")) and not s.startswith("@")]
    return "/" + "/".join(segs)


# ------------------------------------------------------------------ survey ---

def survey(root: Path) -> dict:
    files = list_files(root)
    fileset = set(files)
    langs: Counter = Counter()
    lang_lines: Counter = Counter()
    by_lang: dict[str, list[str]] = defaultdict(list)
    lines_of: dict[str, int] = {}
    for rel in files:
        lang = lang_of(rel)
        if lang:
            n = count_lines(root / rel)
            lines_of[rel] = n
            langs[lang] += 1
            lang_lines[lang] += n
            by_lang[lang].append(rel)

    manifests = [read_manifest(root, r) for r in files
                 if PurePosixPath(r).name in AREA_MANIFESTS | OTHER_MANIFESTS or PurePosixPath(r).name.startswith("Dockerfile")]
    areas = find_areas(manifests)
    docs = [r for r in files if r.lower().endswith((".md", ".mdx")) and (
        "/" not in r or r.lower().startswith(("docs/", "doc/")) or PurePosixPath(r).name.lower().startswith("readme"))]
    tests = [r for r in files if lang_of(r) not in NON_CODE | {None} and TEST_RE.search(r)]

    # ---- conventions
    conv_hits = []
    conv_all = json.loads((SKILL_DIR / "assets" / "conventions.json").read_text())
    conv_data = conv_all["conventions"]
    for c in conv_data:
        pat = re.compile(c["pattern"])
        contains = re.compile(c["contains"], re.M) if c.get("contains") else None
        for rel in files:
            if pat.search(rel) and (not contains or contains.search(read_text(root / rel)[:200_000])):
                hit = {"path": rel, "tech": c["tech"], "role": c["role"], "note": c["note"]}
                if c["role"] in ("route", "api-route") and not contains:
                    url = file_route_url(rel)
                    if url:
                        hit["url"] = url
                conv_hits.append(hit)

    # ---- tools
    ctags_version = lang_ctags.version()
    tools = {"python": sys.version.split()[0], "ctags": ctags_version, "readers": {}}

    # ---- language readers → unified index
    index: dict[str, dict] = {}
    py_files = [root / r for r in by_lang.get("Python", [])]
    py_extras = {}
    if py_files:
        recs, py_extras = lang_python.read(root, py_files)
        index.update(recs)
        tools["readers"]["Python"] = "python-ast"
    js_rel = by_lang.get("JavaScript", []) + by_lang.get("TypeScript", [])
    if js_rel:
        index.update(lang_js.read(root, [root / r for r in js_rel], fileset))
        for l in ("JavaScript", "TypeScript"):
            if by_lang.get(l):
                tools["readers"][l] = "js-reader" + (" + ctags" if ctags_version else "")
    other_code = [r for l, rs in by_lang.items() if l not in DEDICATED | NON_CODE | SCHEMA_LANGS | {"Shell"} for r in rs]
    ctags_defs = lang_ctags.read(root, other_code + js_rel) if ctags_version else {}
    for rel in js_rel:  # ctags adds members the text reader may miss
        have = {d["line"] for d in index.get(rel, {}).get("defs", [])}
        for d in ctags_defs.get(rel, []):
            if d["line"] not in have and d["kind"] in ("method", "class", "interface", "enum", "function", "getter", "setter"):
                index[rel]["defs"].append(d)
                have.add(d["line"])
        if rel in index:
            index[rel]["defs"].sort(key=lambda d: d["line"])
    for rel in other_code:
        if ctags_version:
            index[rel] = {"defs": ctags_defs.get(rel, []), "imports": []}
            tools["readers"][lang_of(rel)] = "ctags"
        else:
            defs = []
            for i, line in enumerate(read_text(root / rel).splitlines(), 1):
                for pat in FALLBACK_DEFS:
                    m = pat.match(line)
                    if m:
                        defs.append({"name": m.group(1), "kind": "definition", "line": i, "signature": line.strip()[:200]})
                        break
            index[rel] = {"defs": defs, "imports": []}
            tools["readers"][lang_of(rel)] = "pattern-fallback"
    for l in SCHEMA_LANGS:
        for rel in by_lang.get(l, []):
            defs = []
            for i, line in enumerate(read_text(root / rel).splitlines(), 1):
                for pat in SCHEMA_DEFS:
                    m = pat.match(line)
                    if m:
                        defs.append({"name": m.group(2), "kind": m.group(1).lower(), "line": i})
                        break
            index[rel] = {"defs": defs, "imports": []}
            tools["readers"][l] = "schema-pattern"
    schema = lang_sql.read(root, by_lang.get("SQL", []), by_lang.get("Prisma", []))
    for a in areas:
        specs: dict[str, str] = {}
        for group in (a["dev_dependencies"], a["dependencies"]):
            for k, v in (group.items() if isinstance(group, dict) else []):
                if isinstance(v, list):  # pyproject dependency groups
                    specs.update({x: "" for x in v if isinstance(x, str)})
                else:
                    specs[k] = v if isinstance(v, str) else ""
        a["lockfile"], a["resolved"] = lockfiles.resolve(root, a["path"], specs, fileset)
    for rel, rec in index.items():
        rec["lang"] = lang_of(rel)
        rec["lines"] = lines_of.get(rel, 0)
        rec["area"] = area_of(rel, areas)

    # ---- file graph (uses / used_by)
    uses: dict[str, set] = defaultdict(set)
    external: Counter = Counter()
    missing: list[dict] = []
    for rel, rec in index.items():
        for imp in rec.get("imports", []):
            if imp.get("defined_in"):
                uses[rel] |= set(imp["defined_in"])
            elif imp.get("resolves_to") and imp["resolves_to"] != rel:
                uses[rel].add(imp["resolves_to"])
            elif imp.get("external"):
                external[imp["external"]] += 1
            elif imp.get("missing"):
                missing.append({"from": f"{rel}:{imp['line']}", "spec": imp["spec"]})
    used_by: dict[str, set] = defaultdict(set)
    for a, bs in uses.items():
        for b in bs:
            used_by[b].add(a)
    for rel, rec in index.items():
        rec["uses"] = sorted(uses.get(rel, ()))
        rec["used_by"] = sorted(used_by.get(rel, ()))
    most_imported = Counter({k: len(v) for k, v in used_by.items()}).most_common(15)
    centrality = graph.top_central(uses, used_by)
    wiring = sorted(((rel, len(rec["uses"])) for rel, rec in index.items()
                     if not rec.get("barrel") and rel not in tests and len(rec["uses"]) >= 3),
                    key=lambda x: -x[1])[:6]

    # ---- callers
    callers: dict[str, list[str]] = defaultdict(list)
    for rel, rec in index.items():  # Python: from the AST
        for name, line, enclosing in rec.pop("calls", []) or []:
            callers[name].append(f"{rel}:{line} ({enclosing})")
    py_names = {d["name"] for r, rec in index.items() if rec.get("lang") == "Python" for d in rec["defs"]}
    callers = defaultdict(list, {k: v for k, v in callers.items() if k in py_names})
    def_count: Counter = Counter(d["name"] for rec in index.values() if rec.get("lang") != "Python"
                                 for d in rec["defs"] if not d.get("scope"))
    names = {n for n, c in def_count.items() if c == 1 and len(n) >= 4 and n.lower() not in COMMON_NAMES}
    text_langs = {"JavaScript", "TypeScript"} | {l for l in by_lang if l not in DEDICATED | NON_CODE | SCHEMA_LANGS}
    for rel, rec in index.items():
        if rec.get("lang") not in text_langs:
            continue
        top = [d for d in rec["defs"] if not d.get("scope")]
        own_lines = {d["line"] for d in rec["defs"]}
        in_block = False  # inside a multi-line `import { ... } from` / `export { ... }` statement
        for i, line in enumerate(read_text(root / rel).splitlines(), 1):
            starts = re.match(r"\s*(import\b|export\s*(type\s*)?(\*|\{)|from\s+\S+\s+import\b)", line)
            if in_block:  # still inside the braces: the block ends at `} from "..."` or a closing `}`
                in_block = not re.search(r"\bfrom\s+[\"']|\}\s*;?\s*$", line)
                continue
            if starts:
                in_block = "{" in line and "}" not in line
                continue
            if i in own_lines:
                continue
            for tok in set(IDENT.findall(line)) & names:
                enclosing = next((d["name"] for d in reversed(top) if d["line"] <= i <= (d.get("end") or d["line"])), None)
                callers[tok].append(f"{rel}:{i}" + (f" ({enclosing})" if enclosing else ""))

    # ---- entry points
    entries = entries_from_scripts(areas, fileset, manifests)
    for h in conv_hits:
        if h["role"] == "entry":
            if not any(e["path"] == h["path"] for e in entries):
                entries.append({"path": h["path"], "why": f"convention: {h['tech']}"})
    for rel, rec in index.items():
        if rec.get("has_main_guard") and not any(e["path"] == rel for e in entries):
            entries.append({"path": rel, "why": "has `if __name__ == \"__main__\"`"})
    # scripts that start a tool without naming a file (e.g. "next dev", "vite", "nuxt dev"):
    # the framework decides what runs, through its file conventions (root layout, pages, routes)
    for a in areas:
        tool_runs = [f"{n}: {c}" for n, c in (a.get("scripts") or {}).items()
                     if isinstance(c, str) and n in ("dev", "start", "serve", "develop")
                     and not any(e["why"].startswith(f"{a['manifest']} script \"{n}\"") for e in entries)]
        if not tool_runs:
            continue
        a["started_by_tool"] = tool_runs
        in_area = [h for h in conv_hits if area_of(h["path"], areas) == a["path"]
                   and h["role"] in ("layout", "middleware", "entry", "composition-root")]
        roots = sorted(in_area, key=lambda h: (h["role"] != "layout", h["path"].count("/")))[:3]
        for h in roots:
            if not any(e["path"] == h["path"] for e in entries):
                entries.append({"path": h["path"], "why": f"started by `{tool_runs[0]}`; {h['tech']} {h['role']} (file convention)"})
    # last resort: well-known file names near the top of an area (not deep inside lib/ or utils/)
    for rel in files:
        if PurePosixPath(rel).name not in ENTRY_NAMES or rel in tests or index.get(rel, {}).get("barrel") \
                or any(e["path"] == rel for e in entries):
            continue
        a = area_of(rel, areas)
        inner = PurePosixPath(rel).relative_to(a) if a != "." else PurePosixPath(rel)
        parts = list(inner.parts[:-1])
        if parts[:1] == ["src"]:
            parts = parts[1:]
        if len(parts) <= 1:
            entries.append({"path": rel, "why": "common entry-point file name"})

    routes, mounts = find_routes(root, [r for r in index if index[r].get("lang") in text_langs | {"Python"}], index)
    for h in conv_hits:
        if h.get("url"):
            routes.append({"method": "FILE", "path": h["url"], "kind": h["role"], "tech": h["tech"], "ref": h["path"]})
    guards = checks.Guards(root, index, conv_all.get("auth_guards", []))
    routes += checks.server_actions(index, guards)
    checks.route_auth(routes, mounts, index, guards)
    missing_files = checks.expected_missing(areas, files, conv_all.get("expectations", []), area_of)

    # ---- notes about tools
    notes = []
    undercovered = {l: n for l, n in langs.items() if l not in DEDICATED | NON_CODE | SCHEMA_LANGS | {"Shell", "Docker"}}
    if not ctags_version and undercovered:
        notes.append("Universal Ctags not found: " + ", ".join(f"{l} ({n} files)" for l, n in undercovered.items())
                     + " only get basic pattern detection. To improve: brew install universal-ctags "
                       "(or apt install universal-ctags).")
    file_routed = [a["path"] for a in areas if a.get("started_by_tool") and any(
        h["role"] in ("route", "api-route") and area_of(h["path"], areas) == a["path"] for h in conv_hits)]
    if file_routed:
        notes.append("Area(s) " + ", ".join(file_routed) + " are started by a framework tool (file-based routing): there may be "
                     "no single composition root. Each route/page file wires its own dependencies; treat wiring "
                     "candidates there as busy files, not as the place the app is assembled.")
    unguarded = [r for r in routes if isinstance(r.get("auth"), dict) and r["auth"].get("status") == "none found"] + [
        {**r, "method": m} for r in routes if r["method"] == "FILE" and isinstance(r.get("auth"), dict)
        for m, v in r["auth"].items() if isinstance(v, dict) and v.get("status") == "none found"]
    if unguarded:
        notes.append(f"{len(unguarded)} endpoint(s) with no auth guard found (server actions, API routes): see --query checks. "
                     "Some may be public on purpose; read each one.")
    for e in missing_files:
        notes.append(f"expected but missing in {e['area']}: {e['expected']} (because of {', '.join(e['because'])}). {e['why']}")
    if missing:
        notes.append(f"{len(missing)} project imports point at files that do not exist on disk "
                     "(often generated code that is gitignored, e.g. an ORM client): see unresolved_imports.")

    return {
        "root": str(root),
        "git": {
            "commit": git(root, "rev-parse", "HEAD"),
            "branch": (lambda b: None if b == "HEAD" else b)(git(root, "rev-parse", "--abbrev-ref", "HEAD")),
            "dirty": bool(git(root, "status", "--porcelain", "--", ".", ":(exclude).repo-map")),
            "uncommitted": (git(root, "status", "--porcelain", "--", ".", ":(exclude).repo-map") or "").splitlines()[:50],
            "recent": (git(root, "log", "--oneline", "-10") or "").splitlines(),
        },
        "tools": tools,
        "notes": notes,
        "files": len(files),
        "languages": [{"lang": l, "files": n, "lines": lang_lines[l]} for l, n in langs.most_common()],
        "areas": [{**a, "files": sum(1 for r in files if area_of(r, areas) == a["path"]),
                   "languages": dict(Counter(lang_of(r) for r in files if area_of(r, areas) == a["path"] and lang_of(r)).most_common(6))}
                  for a in areas],
        "manifests": manifests,
        "docs": docs,
        "entry_points": entries,
        "wiring_candidates": [{"path": p, "imports_project_files": n} for p, n in wiring],
        "conventions": conv_hits,
        "routes": routes,
        "route_mounts": mounts,
        "unguarded_endpoints": [{"method": r["method"], "path": r.get("full_path", r["path"]), "ref": r["ref"]} for r in unguarded],
        "expected_missing": missing_files,
        "schema": schema,
        "tests": {"count": len(tests), "files": tests[:60]},
        "most_imported": most_imported,
        "centrality": centrality,
        "external_imports": external.most_common(40),
        "unresolved_imports": missing[:40],
        "index": index,
        "callers": {k: v for k, v in sorted(callers.items())},
        **({"python": py_extras} if py_extras else {}),
        "tree": files,
    }


# ------------------------------------------------------------------- query ---

def query(path: Path, args: list[str]) -> int:
    """Print one slice of survey.json so the whole file never has to be read."""
    data = json.loads(path.read_text())
    kind, rest = args[0], args[1:]
    idx = data.get("index", {})
    dump = lambda x: print(json.dumps(x, indent=1, ensure_ascii=False))  # noqa: E731
    if kind == "keys":
        dump({k: (sorted(v)[:12] if isinstance(v, dict) else type(v).__name__) for k, v in data.items()})
    elif kind == "file" and rest:
        rec = idx.get(rest[0])
        dump(rec if rec else {"error": f"not in the index: {rest[0]} (code files only; check the path)"})
    elif kind == "imports" and rest:
        rec = idx.get(rest[0], {})
        dump({"uses": rec.get("uses", []), "used_by": rec.get("used_by", []),
              "external": sorted({i["external"] for i in rec.get("imports", []) if i.get("external")})})
    elif kind == "callers" and rest:
        print("\n".join(data.get("callers", {}).get(rest[0], [])) or "(no name-matched callers)")
    elif kind in ("routes", "areas", "conventions"):
        dump(data.get(kind, []) if kind != "routes" else {"routes": data.get("routes", []), "mounts": data.get("route_mounts", [])})
    elif kind == "schema":
        sc = data.get("schema") or {}
        if rest:
            t = sc.get("tables", {}).get(rest[0])
            dump(t if t else {"error": f"no table {rest[0]}; tables: {sorted(sc.get('tables', {}))}"})
        else:
            dump({"tables": lang_sql.summary(sc), "enums": sc.get("enums", {}), "functions": sc.get("functions", []),
                  "files": sc.get("files", []), "statements_not_understood": sc.get("skipped", 0)})
    elif kind == "checks":
        dump({"unguarded_endpoints": data.get("unguarded_endpoints", []), "expected_missing": data.get("expected_missing", []),
              "guarded": [{"method": r["method"], "path": r.get("full_path", r["path"]), "auth": r["auth"]}
                          for r in data.get("routes", []) if isinstance(r.get("auth"), dict) and r["auth"].get("status") == "guarded"]})
    elif kind == "entries":
        dump({"entry_points": data.get("entry_points", []), "wiring_candidates": data.get("wiring_candidates", [])})
    elif kind == "centrality":
        dump(data.get("centrality") or {"error": "no file graph: no readable imports were found"})
    else:
        print("usage: --query keys | file <path> | imports <path> | callers <name> | routes | areas | entries | centrality | conventions"
              " | schema [table] | checks",
              file=sys.stderr)
        return 2
    return 0


# -------------------------------------------------------------------- main ---

def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("root", nargs="?", default=".")
    ap.add_argument("--out")
    ap.add_argument("--quiet", action="store_true")
    ap.add_argument("--query", nargs="+", metavar="ARG")
    ns = ap.parse_args()
    root = Path(ns.root).resolve()
    out = Path(ns.out) if ns.out else root / ".repo-map" / "survey.json"
    if ns.query:
        return query(out, ns.query)
    if sys.version_info < (3, 11):
        print(f"repo-map needs Python 3.11+, this is {sys.version.split()[0]}. "
              "Run with: uv run --no-project --python 3.12 python survey.py ...", file=sys.stderr)
        return 3
    if not root.is_dir():
        print(f"not a directory: {root}", file=sys.stderr)
        return 2

    result = survey(root)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, indent=1, ensure_ascii=False))

    if not ns.quiet:
        g, t = result["git"], result["tools"]
        for n in result["notes"]:
            print(f"note: {n}")
        print(f"repo: {root}")
        print(f"commit: {g['commit']} ({g['branch'] or 'detached'}){' DIRTY: ' + str(len(g['uncommitted'])) + ' changed' if g['dirty'] else ''}")
        print(f"tools: python {t['python']}, ctags {t['ctags'] or 'no'}; readers: "
              + ", ".join(f"{l}={r}" for l, r in t["readers"].items()))
        print(f"files: {result['files']}  " + ", ".join(f"{l['lang']} {l['files']}f/{l['lines']}l" for l in result["languages"][:9]))
        print("areas:")
        for a in result["areas"]:
            print(f"  {a['path']:<14} {a['manifest']}  {a['files']} files  {a['languages']}  scripts: {', '.join(list(a['scripts'])[:6]) or '-'}")
            if a.get("lockfile"):
                print(f"  {'':<14} installed ({a['lockfile']}): " + ", ".join(f"{n} {v}" for n, v in list(a["resolved"].items())[:10]))
        print("entry points:")
        for e in result["entry_points"][:15]:
            print(f"  {e['path']}  ← {e['why']}")
        print("wiring candidates:", ", ".join(f"{w['path']}({w['imports_project_files']})" for w in result["wiring_candidates"]) or "-")
        print("conventions:", ", ".join(sorted({f"{c['tech']}:{c['role']}" for c in result["conventions"]})) or "-")
        print(f"routes: {len(result['routes'])}  mounts: {len(result['route_mounts'])}")
        for r in result["routes"][:40]:
            auth = r.get("auth")
            mark = "" if not isinstance(auth, dict) else (
                f"  [auth: {auth['guard']}]" if auth.get("status") == "guarded" else "  [auth: none found]" if auth.get("status") else
                "  [auth: " + ", ".join(f"{m} {'none found' if v.get('status') != 'guarded' else v['guard']}" for m, v in auth.items()) + "]")
            print(f"  {r['method']:<6} {r.get('full_path', r['path']):<34} {r.get('handler') or r.get('kind') or ''}  {r['ref']}{mark}")
        sc = result["schema"]
        if sc["tables"]:
            print(f"schema: {len(sc['tables'])} tables from {len(sc['files'])} file(s); "
                  f"RLS on {sum(1 for t in sc['tables'].values() if t['rls'])}, "
                  f"policies {sum(len(t['policies']) for t in sc['tables'].values())}; --query schema [table]")
        regs = (result.get("python") or {}).get("registrations") or []
        if regs:
            print("python registration calls:")
            for r in regs[:30]:
                print(f"  {r['call']}({', '.join(r['args'])})  {r['ref']}")
        print("most imported:", ", ".join(f"{p}({n})" for p, n in result["most_imported"][:8]) or "-")
        print("external:", ", ".join(f"{m}({n})" for m, n in result["external_imports"][:15]) or "-")
        print(f"tests: {result['tests']['count']} files   docs: {len(result['docs'])}")
        print(f"→ {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
