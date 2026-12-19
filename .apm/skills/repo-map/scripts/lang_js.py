"""JavaScript / TypeScript reader for survey.py (Node, Express, Next.js, Nest, Vite, ... alike).

Reads text, not a full parser: top-level definitions with their end line, class
methods, exports, imports (ES modules, re-exports, require, dynamic import),
path aliases from tsconfig/jsconfig "paths", and barrel files (files that only
re-export). Framework knowledge does not live here: see assets/conventions.json.
"""
from __future__ import annotations

import json
import re
from pathlib import Path, PurePosixPath

EXTS = (".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts")
JS_TO_TS = {".js": (".ts", ".tsx"), ".jsx": (".tsx",), ".mjs": (".mts",), ".cjs": (".cts",)}

DEF_PATTERNS = [
    ("function", re.compile(r"^(export\s+)?(default\s+)?(async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)")),
    ("class", re.compile(r"^(export\s+)?(default\s+)?(abstract\s+)?class\s+([A-Za-z_$][\w$]*)")),
    ("interface", re.compile(r"^(export\s+)?(default\s+)?()()interface\s+([A-Za-z_$][\w$]*)")),
    ("type", re.compile(r"^(export\s+)?()()(declare\s+)?type\s+([A-Za-z_$][\w$]*)\s*(<[^=]*>)?\s*=")),
    ("enum", re.compile(r"^(export\s+)?()()(const\s+)?enum\s+([A-Za-z_$][\w$]*)")),
    ("const", re.compile(r"^(export\s+)?()()(const|let|var)\s+([A-Za-z_$][\w$]*)\s*(:[^=]+)?=")),
]
METHOD = re.compile(
    r"^\s+(?:(?:public|private|protected|static|async|readonly|override|get|set)\s+)*"
    r"(#?[A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\([^;]*$")
NOT_METHODS = {"if", "for", "while", "switch", "catch", "return", "function", "constructor_", "super", "new"}
IMPORT_FROM = re.compile(r"^\s*import\s+(type\s+)?([\s\S]*?)\s+from\s+[\"']([^\"']+)[\"']", re.M)
IMPORT_BARE = re.compile(r"^\s*import\s+[\"']([^\"']+)[\"']", re.M)
EXPORT_FROM = re.compile(r"^\s*export\s+(type\s+)?(\*(?:\s+as\s+[\w$]+)?|\{[\s\S]*?\})\s+from\s+[\"']([^\"']+)[\"']", re.M)
REQUIRE = re.compile(r"\brequire\(\s*[\"']([^\"']+)[\"']\s*\)")
DYN_IMPORT = re.compile(r"\bimport\(\s*[\"']([^\"']+)[\"']\s*\)")
EXPORT_LIST = re.compile(r"^\s*export\s*\{([^}]*)\}\s*;?\s*$", re.M)
EXPORT_DEFAULT_NAME = re.compile(r"^\s*export\s+default\s+([A-Za-z_$][\w$]*)\s*;?\s*$", re.M)
COMMENT_LINE = re.compile(r"^\s*(//|/\*|\*|\*/)")


def _strip_json_comments(text: str) -> str:
    """JSONC → JSON: drop // and /* */ comments outside strings, and trailing commas."""
    out, i, n, in_str = [], 0, len(text), False
    while i < n:
        ch = text[i]
        if in_str:
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                out.append(text[i + 1])
                i += 1
            elif ch == '"':
                in_str = False
        elif ch == '"':
            in_str = True
            out.append(ch)
        elif text.startswith("//", i):
            while i < n and text[i] != "\n":
                i += 1
            continue
        elif text.startswith("/*", i):
            end = text.find("*/", i + 2)
            i = n if end < 0 else end + 2
            continue
        else:
            out.append(ch)
        i += 1
    return re.sub(r",(\s*[}\]])", r"\1", "".join(out))


def _load_tsconfig(path: Path, seen: set | None = None) -> dict:
    seen = seen or set()
    if path in seen or not path.is_file():
        return {}
    seen.add(path)
    try:
        data = json.loads(_strip_json_comments(path.read_text(encoding="utf-8")))
    except (json.JSONDecodeError, OSError):
        return {}
    opts = dict(data.get("compilerOptions") or {})
    base_dir = path.parent
    ext = data.get("extends")
    if isinstance(ext, str) and ext.startswith("."):
        parent = _load_tsconfig((path.parent / ext).with_suffix(".json") if not ext.endswith(".json") else path.parent / ext, seen)
        merged = dict(parent.get("compilerOptions") or {})
        merged.update(opts)
        if "paths" not in opts and "paths" in merged:
            base_dir = Path(parent.get("_base", base_dir))
        opts = merged
    if "baseUrl" in opts:
        base_dir = (path.parent / opts["baseUrl"]).resolve()
    return {"compilerOptions": opts, "_base": str(base_dir)}


def _names(clause: str) -> list[str]:
    clause = clause.strip()
    out = []
    m = re.match(r"^([A-Za-z_$][\w$]*)\s*(,|$)", clause)
    if m:
        out.append("default")
        clause = clause[m.end():].strip()
    if clause.startswith("*"):
        out.append("*")
    b = re.search(r"\{([\s\S]*)\}", clause)
    if b:
        for part in b.group(1).split(","):
            part = re.sub(r"^\s*type\s+", "", part).strip()
            if part:
                out.append(part.split(" as ")[0].strip())
    return out


def _block_end(lines: list[str], start: int) -> int:
    """1-based end line of the block that starts at line `start` (braces; else the statement)."""
    depth, opened = 0, False
    for i in range(start - 1, min(len(lines), start + 2000)):
        line = re.sub(r"([\"'`])(?:\\.|(?!\1).)*\1", "", lines[i])  # drop simple strings
        line = line.split("//")[0]
        for ch in line:
            if ch in "{([":
                depth += 1
                opened = True
            elif ch in "})]":
                depth -= 1
        if opened and depth <= 0:
            return i + 1
        if not opened and (line.rstrip().endswith(";") or (i > start - 1 and not line.strip())):
            return i + 1
    return start


def is_barrel(text: str) -> bool:
    lines = [l for l in text.splitlines() if l.strip() and not COMMENT_LINE.match(l)]
    if not lines:
        return False
    joined = "\n".join(lines)
    stmts = [s for s in re.split(r";|\n(?=\s*(?:export|import)\b)", joined) if s.strip()]
    # a barrel only imports and re-exports: `export ... from`, or `import {a}` followed by `export {a}`
    return all(re.match(r"^\s*(export|import)\b[\s\S]*\bfrom\b", s) or re.match(r"^\s*import\s+[\"']", s)
               or re.match(r"^\s*export\s*(type\s*)?\{[^}]*\}\s*$", s)
               for s in stmts) and any("export" in s for s in stmts)


def read_defs(text: str) -> list[dict]:
    lines = text.splitlines()
    defs = []
    class_stack: list[tuple[str, int]] = []
    for i, line in enumerate(lines, 1):
        while class_stack and i > class_stack[-1][1]:
            class_stack.pop()
        if not line.startswith((" ", "\t")):
            for kind, pat in DEF_PATTERNS:
                m = pat.match(line)
                if m:
                    name = m.group(5) if kind in ("interface", "type", "enum", "const") else m.group(4)
                    end = _block_end(lines, i)
                    sig_lines = [line.strip()]
                    j = i
                    while j < min(len(lines), i + 4) and not re.search(r"(\{|=>|;)\s*$", sig_lines[-1]):
                        sig_lines.append(lines[j].strip())
                        j += 1
                    real_kind = kind
                    if kind == "const" and re.search(r"=\s*(async\s*)?(\([^)]*\)|[A-Za-z_$][\w$]*)\s*(:[^=]+)?=>|=\s*(async\s+)?function\b",
                                                     " ".join(sig_lines)):
                        real_kind = "function"
                    defs.append({
                        "name": name, "kind": real_kind, "line": i, "end": end,
                        "signature": " ".join(sig_lines)[:200], "exported": bool(m.group(1)),
                        **({"default_export": True} if m.group(2) else {}),
                    })
                    if kind == "class":
                        class_stack.append((name, end))
                    break
        elif class_stack:
            m = METHOD.match(line)
            indent = len(line) - len(line.lstrip())
            if m and m.group(1) not in NOT_METHODS and indent <= 4 and not line.strip().startswith(("return", "await", "this.")):
                defs.append({"name": m.group(1), "kind": "method", "scope": class_stack[-1][0], "line": i,
                             "end": _block_end(lines, i), "signature": line.strip()[:200]})
    # names exported later with `export { a, b }` or `export default a`
    exported_later = set()
    for m in EXPORT_LIST.finditer(text):
        exported_later |= {p.split(" as ")[0].strip() for p in m.group(1).split(",") if p.strip()}
    for m in EXPORT_DEFAULT_NAME.finditer(text):
        exported_later.add(m.group(1))
    for d in defs:
        if d.get("scope") is None and d["name"] in exported_later:
            d["exported"] = True
    return defs


def read_imports(text: str) -> list[dict]:
    out = []

    def line_of(pos: int) -> int:
        return text.count("\n", 0, pos) + 1

    for m in IMPORT_FROM.finditer(text):
        out.append({"spec": m.group(3), "line": line_of(m.start(3)), "names": _names(m.group(2)),
                    "type_only": bool(m.group(1))})
    for m in IMPORT_BARE.finditer(text):
        out.append({"spec": m.group(1), "line": line_of(m.start(1)), "names": []})
    for m in EXPORT_FROM.finditer(text):
        clause = m.group(2)
        out.append({"spec": m.group(3), "line": line_of(m.start(3)),
                    "names": ["*"] if clause.startswith("*") else _names(clause), "reexport": True,
                    "type_only": bool(m.group(1))})
    for pat in (REQUIRE, DYN_IMPORT):
        for m in pat.finditer(text):
            out.append({"spec": m.group(1), "line": line_of(m.start(1)), "names": ["*"]})
    return sorted(out, key=lambda x: x["line"])


class Resolver:
    """Turns an import specifier into a project file path (posix, relative to root)."""

    def __init__(self, root: Path, files: set[str]):
        self.root = root
        self.files = files
        self._tsconfigs: dict[str, dict] = {}

    def _config_for(self, rel_dir: PurePosixPath) -> dict:
        key = str(rel_dir)
        if key not in self._tsconfigs:
            cfg = {}
            d = rel_dir
            while True:
                for name in ("tsconfig.json", "jsconfig.json"):
                    p = self.root / d / name
                    if p.is_file():
                        cfg = _load_tsconfig(p)
                        break
                if cfg or str(d) in ("", "."):
                    break
                d = d.parent
            self._tsconfigs[key] = cfg
        return self._tsconfigs[key]

    def _probe(self, base: PurePosixPath) -> str | None:
        s = str(base)
        cands = [s]
        for js, tss in JS_TO_TS.items():
            if s.endswith(js):
                cands += [s[: -len(js)] + t for t in tss]
        cands += [s + e for e in EXTS] + [s + ".d.ts"] + [f"{s}/index{e}" for e in EXTS]
        for c in cands:
            c = str(PurePosixPath(c))
            if c in self.files:
                return c
        return None

    def resolve(self, from_file: str, spec: str) -> tuple[str | None, str | None]:
        """Returns (project_path, None) or (None, reason) where reason is 'external' or 'missing'."""
        src = PurePosixPath(from_file)
        if spec.startswith("."):
            base = PurePosixPath(_norm(str(src.parent / spec)))
            hit = self._probe(base)
            return (hit, None) if hit else (None, "missing")
        cfg = self._config_for(src.parent)
        opts = cfg.get("compilerOptions") or {}
        base_dir = Path(cfg.get("_base", self.root))
        for pattern, targets in (opts.get("paths") or {}).items():
            pre, star, post = pattern.partition("*")
            if (star and spec.startswith(pre) and spec.endswith(post)) or (not star and spec == pattern):
                middle = spec[len(pre): len(spec) - len(post) if post else None] if star else ""
                for t in targets:
                    target = (base_dir / t.replace("*", middle)).resolve()
                    try:
                        rel = PurePosixPath(target.relative_to(self.root.resolve()).as_posix())
                    except ValueError:
                        continue
                    hit = self._probe(rel)
                    if hit:
                        return hit, None
                return None, "missing"
        if "baseUrl" in (opts or {}):
            try:
                rel = PurePosixPath((base_dir / spec).resolve().relative_to(self.root.resolve()).as_posix())
                hit = self._probe(rel)
                if hit:
                    return hit, None
            except ValueError:
                pass
        return None, "external"


def _norm(path: str) -> str:
    parts = []
    for p in path.split("/"):
        if p == "..":
            if parts:
                parts.pop()
        elif p not in (".", ""):
            parts.append(p)
    return "/".join(parts)


def package_name(spec: str) -> str:
    if spec.startswith("node:"):
        return spec
    parts = spec.split("/")
    return "/".join(parts[:2]) if spec.startswith("@") and len(parts) > 1 else parts[0]


def read(root: Path, files: list[Path], all_files: set[str]) -> dict:
    """Index records for JS/TS files, with imports resolved and barrels followed."""
    resolver = Resolver(root, all_files)
    records: dict[str, dict] = {}
    for path in files:
        rel = path.relative_to(root).as_posix()
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError as exc:
            records[rel] = {"error": str(exc), "defs": [], "imports": []}
            continue
        imports = read_imports(text)
        for imp in imports:
            target, reason = resolver.resolve(rel, imp["spec"])
            imp["resolves_to"] = target
            if not target:
                imp["external" if reason == "external" else "missing"] = (
                    package_name(imp["spec"]) if reason == "external" else True)
        records[rel] = {"defs": read_defs(text), "imports": imports, "barrel": is_barrel(text)}
        # a "use client" / "use server" line at the top of the file (React Server Components)
        directive = re.search(r"^\s*[\"'](use (?:client|server))[\"']", "\n".join(text.splitlines()[:3]), re.M)
        if directive:
            records[rel]["directive"] = directive.group(1)
    _follow_barrels(records)
    return records


def _exports(records: dict, path: str, name: str, depth: int = 0) -> str | None:
    """Which file actually defines `name` exported from `path` (following re-exports)."""
    rec = records.get(path)
    if not rec or depth > 6:
        return None
    if any(d["name"] == name and d.get("exported") for d in rec["defs"]) or (
            name == "default" and any(d.get("default_export") for d in rec["defs"])):
        return path
    for imp in rec["imports"]:
        if imp.get("reexport") and imp.get("resolves_to"):
            if name in imp["names"]:
                return _exports(records, imp["resolves_to"], name, depth + 1) or imp["resolves_to"]
            if "*" in imp["names"]:
                hit = _exports(records, imp["resolves_to"], name, depth + 1)
                if hit:
                    return hit
    return None


def _follow_barrels(records: dict) -> None:
    """For imports that go through a barrel, record the files that really define the names."""
    for rec in records.values():
        for imp in rec.get("imports", []):
            target = imp.get("resolves_to")
            if target and records.get(target, {}).get("barrel") and not imp.get("reexport"):
                real = sorted({f for n in imp["names"] if n not in ("*", "default")
                               for f in [_exports(records, target, n)] if f and f != target})
                if real:
                    imp["via_barrel"] = target
                    imp["defined_in"] = real
