"""Python reader for survey.py: definitions, imports and call sites from the AST.

Returns per-file records in the shared index format:
    {path: {"defs": [...], "imports": [...], "calls": [(name, line, enclosing)], ...}}
plus Python-only extras (Protocols, implementations, registration calls).
"""
from __future__ import annotations

import ast
from pathlib import Path

REGISTRATION_CALLS = {
    "add_node", "add_edge", "add_conditional_edges", "set_entry_point", "add_parser",
    "add_subparsers", "add_command", "add_typer", "include_router", "register",
    "add_url_rule", "add_api_route",
}


def _roots(root: Path, files: list[Path]) -> list[Path]:
    """Directories that act as import roots: every src/ that holds Python files, then the repo root."""
    roots = sorted({p for f in files for p in f.parents if p.name == "src" and p.is_relative_to(root)},
                   key=lambda p: -len(p.parts))
    return [*roots, root]


def _module(path: Path, roots: list[Path]) -> str:
    for r in roots:
        if path.is_relative_to(r):
            parts = list(path.relative_to(r).with_suffix("").parts)
            if parts and parts[-1] == "__init__":
                parts = parts[:-1]
            return ".".join(parts)
    return path.stem


def _ann(node: ast.AST | None) -> str | None:
    return ast.unparse(node) if node is not None else None


def _signature(fn: ast.FunctionDef | ast.AsyncFunctionDef) -> str:
    args = fn.args
    parts = []
    positional = args.posonlyargs + args.args
    defaults = [None] * (len(positional) - len(args.defaults)) + list(args.defaults)
    for a, d in zip(positional, defaults):
        s = a.arg + (f": {_ann(a.annotation)}" if a.annotation else "")
        parts.append(s + (f" = {ast.unparse(d)}" if d is not None else ""))
    if args.vararg:
        parts.append("*" + args.vararg.arg)
    elif args.kwonlyargs:
        parts.append("*")
    for a, d in zip(args.kwonlyargs, args.kw_defaults):
        s = a.arg + (f": {_ann(a.annotation)}" if a.annotation else "")
        parts.append(s + (f" = {ast.unparse(d)}" if d is not None else ""))
    if args.kwarg:
        parts.append("**" + args.kwarg.arg)
    ret = f" -> {_ann(fn.returns)}" if fn.returns else ""
    prefix = "async def " if isinstance(fn, ast.AsyncFunctionDef) else "def "
    return f"{prefix}{fn.name}({', '.join(parts)}){ret}"


def _doc(node: ast.AST) -> str | None:
    doc = ast.get_docstring(node)  # type: ignore[arg-type]
    return doc.strip().splitlines()[0] if doc else None


def _calls(node: ast.AST) -> list[tuple[str, int]]:
    out = []
    for sub in ast.walk(node):
        if isinstance(sub, ast.Call):
            f = sub.func
            name = f.id if isinstance(f, ast.Name) else f.attr if isinstance(f, ast.Attribute) else None
            if name:
                out.append((name, sub.lineno))
    return out


def _import_names(mod: str, node: ast.ImportFrom | ast.Import, alias: ast.alias) -> list[str]:
    if isinstance(node, ast.Import):
        return [alias.name]
    base = node.module or ""
    if node.level:
        pkg = mod.split(".")
        pkg = pkg[: len(pkg) - node.level] if len(pkg) >= node.level else []
        base = ".".join([*pkg, base] if base else pkg)
    return [f"{base}.{alias.name}" if base else alias.name, base]


def read(root: Path, files: list[Path]) -> tuple[dict, dict]:
    """Returns (index_records, extras)."""
    roots = _roots(root, files)
    by_module: dict[str, str] = {}
    trees: dict[str, tuple[str, ast.Module]] = {}
    records: dict[str, dict] = {}
    for path in files:
        rel = path.relative_to(root).as_posix()
        mod = _module(path, roots)
        by_module[mod] = rel
        try:
            trees[rel] = (mod, ast.parse(path.read_text(encoding="utf-8"), filename=rel))
        except (SyntaxError, UnicodeDecodeError, ValueError) as exc:
            records[rel] = {"error": f"{type(exc).__name__}: {exc}", "defs": [], "imports": [], "calls": []}

    def to_file(name: str) -> str | None:
        while name:
            if name in by_module:
                return by_module[name]
            name = name.rpartition(".")[0]
        return None

    protocols, implementations, registrations = [], [], []
    for rel, (mod, tree) in trees.items():
        rec = {"doc": _doc(tree), "defs": [], "imports": [], "calls": [], "has_main_guard": False}
        for node in tree.body:
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                for alias in node.names:
                    names = _import_names(mod, node, alias)
                    target = next((t for t in map(to_file, names) if t), None)
                    rec["imports"].append({
                        "spec": names[0], "line": node.lineno, "names": [alias.asname or alias.name],
                        "resolves_to": target if target != rel else None,
                        "external": None if target else (names[0].split(".")[0] or names[-1].split(".")[0]),
                    })
            elif isinstance(node, ast.ClassDef):
                bases = [ast.unparse(b) for b in node.bases]
                is_protocol = any(b.endswith("Protocol") for b in bases)
                rec["defs"].append({
                    "name": node.name, "kind": "protocol" if is_protocol else "class", "line": node.lineno,
                    "end": node.end_lineno, "signature": f"class {node.name}({', '.join(bases)})" if bases else f"class {node.name}",
                    "doc": _doc(node), "exported": not node.name.startswith("_"),
                })
                methods = []
                for item in node.body:
                    if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                        methods.append(item.name)
                        rec["defs"].append({
                            "name": item.name, "kind": "method", "scope": node.name, "line": item.lineno,
                            "end": item.end_lineno, "signature": _signature(item), "doc": _doc(item),
                        })
                        rec["calls"] += [(n, l, f"{node.name}.{item.name}") for n, l in _calls(item)]
                if is_protocol:
                    protocols.append({"name": node.name, "ref": f"{rel}:{node.lineno}", "methods": methods})
                elif bases:
                    implementations.append({"class": node.name, "ref": f"{rel}:{node.lineno}", "bases": bases})
            elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                rec["defs"].append({
                    "name": node.name, "kind": "function", "line": node.lineno, "end": node.end_lineno,
                    "signature": _signature(node), "doc": _doc(node),
                    "decorators": [ast.unparse(d) for d in node.decorator_list],
                    "exported": not node.name.startswith("_"),
                })
                rec["calls"] += [(n, l, node.name) for n, l in _calls(node)]
            elif isinstance(node, ast.If) and "__name__" in ast.unparse(node.test):
                rec["has_main_guard"] = True
        for sub in ast.walk(tree):
            if isinstance(sub, ast.Call) and isinstance(sub.func, ast.Attribute) and sub.func.attr in REGISTRATION_CALLS:
                registrations.append({"call": sub.func.attr, "args": [ast.unparse(a) for a in sub.args[:3]],
                                      "ref": f"{rel}:{sub.lineno}"})
        records[rel] = rec
    extras = {
        "import_roots": [r.relative_to(root).as_posix() or "." for r in roots],
        "protocols": protocols, "implementations": implementations, "registrations": registrations,
    }
    return records, extras
