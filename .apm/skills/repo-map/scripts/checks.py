"""Checks for repo-map that point the reader at likely problems: entry points without an auth
guard, and files a dependency normally needs but the repo does not have.

Standard library only. Everything here is matched by name and shape, so each result is a
lead to read, never proof: a route with no guard found may be public on purpose (login,
health check), and a guard may live somewhere the matcher cannot see.
The guard names and the expectations are data in assets/conventions.json.
"""
from __future__ import annotations

import re
from pathlib import Path, PurePosixPath

CALL = re.compile(r"(?<![\w$.])([A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*)\s*\(")
DECORATOR = re.compile(r"^\s*@([\w.]+)")
DEPENDS = re.compile(r"\b(?:Depends|Security)\(\s*([\w.]+)")
KEYWORDS = {"if", "for", "while", "switch", "catch", "return", "function", "await", "typeof", "new", "async",
            "super", "import", "require", "print", "len", "isinstance", "str", "int", "dict", "list", "set"}


class Guards:
    def __init__(self, root: Path, index: dict, patterns: list[str]):
        self.root, self.index = root, index
        self.pats = [re.compile(p, re.I) for p in patterns]
        self._lines: dict[str, list[str]] = {}

    def lines(self, rel: str) -> list[str]:
        if rel not in self._lines:
            try:
                self._lines[rel] = (self.root / rel).read_text(encoding="utf-8", errors="replace").splitlines()
            except OSError:
                self._lines[rel] = []
        return self._lines[rel]

    def is_guard(self, name: str) -> bool:
        name = name.replace("?.", ".")
        return any(p.fullmatch(name) for p in self.pats)

    def _scan(self, rel: str, start: int, end: int) -> tuple[str, int] | None:
        lines = self.lines(rel)
        for i in range(max(1, start), min(len(lines), end) + 1):
            line = lines[i - 1]
            names = [m.group(1) for m in CALL.finditer(line)] + [m.group(1) for m in DEPENDS.finditer(line)]
            if (d := DECORATOR.match(line)):
                names.append(d.group(1))
            for n in names:
                if self.is_guard(n):
                    return n.replace("?.", "."), i
        return None

    def _def(self, rel: str, name: str) -> dict | None:
        return next((d for d in self.index.get(rel, {}).get("defs", [])
                     if d["name"] == name and not d.get("scope")), None)

    def _targets(self, rel: str, token: str) -> list[tuple[str, str]]:
        """Where a name used in `rel` is defined: (file, original name)."""
        if self._def(rel, token):
            return [(rel, token)]
        text = "\n".join(self.lines(rel))
        out = []
        for imp in self.index.get(rel, {}).get("imports", []):
            for orig in imp.get("names", []):
                if orig == token or re.search(rf"\b{re.escape(orig)}\s+as\s+{re.escape(token)}\b", text):
                    files = imp.get("defined_in") or ([imp["resolves_to"]] if imp.get("resolves_to") else [])
                    out += [(f, orig) for f in files]
        return out

    def find(self, rel: str, name: str, depth: int = 3, chain: list[str] | None = None) -> dict | None:
        """A guard call inside `name` (defined in or imported by `rel`), following project calls `depth` levels."""
        chain = chain or []
        for frel, fname in self._targets(rel, name) or [(rel, name)]:
            d = self._def(frel, fname)
            if not d:
                continue
            start, end = d["line"], d.get("end") or d["line"]
            lines = self.lines(frel)
            while start > 1 and DECORATOR.match(lines[start - 2]):  # decorators sit above the def
                start -= 1
            here = chain + [f"{fname} ({frel}:{d['line']})"]
            hit = self._scan(frel, start, end)
            if hit:
                return {"status": "guarded", "guard": hit[0], "ref": f"{frel}:{hit[1]}", "via": here}
            if depth == 0:
                continue
            called = {m.group(1).split(".")[0] for i in range(d["line"], end + 1) if i <= len(lines)
                      for m in CALL.finditer(lines[i - 1])} - KEYWORDS - {fname}
            for tok in sorted(called):
                if self._targets(frel, tok):
                    got = self.find(frel, tok, depth - 1, here)
                    if got:
                        return got
        return None

    def file_level(self, rel: str) -> dict | None:
        """A guard applied to a whole router file: router.use(requireAuth)."""
        for i, line in enumerate(self.lines(rel), 1):
            m = re.search(r"\.use\(\s*([\w.]+)\s*[,)]", line)
            if m and self.is_guard(m.group(1)):
                return {"status": "guarded", "guard": m.group(1), "ref": f"{rel}:{i}", "via": ["router-level use()"]}
        return None


NONE = {"status": "none found", "note": "no auth guard call found in the handler or the functions it calls (3 levels); "
                                         "check whether it is meant to be public"}


def server_actions(index: dict, guards: Guards) -> list[dict]:
    """Every exported function of a "use server" file is an endpoint the browser can call."""
    out = []
    for rel, rec in sorted(index.items()):
        if rec.get("directive") != "use server":
            continue
        for d in rec.get("defs", []):
            if d.get("exported") and not d.get("scope") and d["kind"] in ("function", "method", "const"):
                out.append({"method": "ACTION", "path": f"{rel}#{d['name']}", "handler": d["name"],
                            "ref": f"{rel}:{d['line']}", "kind": "server-action",
                            "auth": guards.find(rel, d["name"]) or NONE})
        for imp in rec.get("imports", []):
            if imp.get("reexport") and not imp.get("type_only"):
                for n in imp.get("names", []):
                    if n not in ("*", "default"):
                        out.append({"method": "ACTION", "path": f"{rel}#{n}", "handler": n, "ref": f"{rel}:{imp['line']}",
                                    "kind": "server-action (re-export)", "auth": guards.find(rel, n) or NONE})
    return out


def route_auth(routes: list[dict], mounts: list[dict], index: dict, guards: Guards) -> None:
    """Adds `auth` to code-declared routes and to file-based API routes."""
    guarded_files: dict[str, dict] = {}
    for mt in mounts:
        g = next((m for m in mt.get("middleware", []) if guards.is_guard(m)), None)
        if g and mt.get("target"):
            guarded_files[mt["target"]] = {"status": "guarded", "guard": g, "ref": mt["ref"], "via": ["mount"]}
    for r in routes:
        if r["method"] in ("param", "ACTION"):
            continue
        rel = r["ref"].rsplit(":", 1)[0] if r["method"] != "FILE" else r["ref"]
        if r["method"] == "FILE":
            if r.get("kind") != "api-route":
                continue
            per = {}
            for d in index.get(rel, {}).get("defs", []):
                if d.get("exported") and re.fullmatch(r"GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS", d["name"]):
                    per[d["name"]] = guards.find(rel, d["name"]) or NONE
            if per:
                r["auth"] = per
            continue
        g = next((m for m in r.get("middleware", []) if guards.is_guard(m)), None)
        if g:
            r["auth"] = {"status": "guarded", "guard": g, "ref": r["ref"], "via": ["route middleware"]}
        elif rel in guarded_files or (fl := guards.file_level(rel)):
            r["auth"] = guarded_files.get(rel) or fl
        elif r.get("handler") and r["handler"] != "(inline function)":
            r["auth"] = guards.find(rel, r["handler"]) or NONE
        else:
            line = int(r["ref"].rsplit(":", 1)[1])
            hit = guards._scan(rel, line, line + 30)
            r["auth"] = {"status": "guarded", "guard": hit[0], "ref": f"{rel}:{hit[1]}", "via": ["inline handler"], "guess": True} \
                if hit else NONE


def dep_names(area: dict) -> set[str]:
    names = set()
    for group in (area.get("dependencies") or {}, area.get("dev_dependencies") or {}):
        items = group.items() if isinstance(group, dict) else [(g, "") for g in group]
        for k, v in items:
            if isinstance(v, list):  # pyproject dependency groups: {"dev": ["pytest>=8"]}
                names |= {re.match(r"[\w.@/-]+", x).group(0).lower() for x in v if isinstance(x, str) and re.match(r"[\w.@/-]+", x)}
            elif (m := re.match(r"[\w.@/-]+", k)):
                names.add(m.group(0).lower())
    return names


def expected_missing(areas: list[dict], files: list[str], expectations: list[dict], area_of) -> list[dict]:
    out = []
    for a in areas:
        deps = dep_names(a)
        mine = [f for f in files if area_of(f, areas) == a["path"]]
        for e in expectations:
            need_all = [d.lower() for d in e.get("when", [])]
            need_any = [d.lower() for d in e.get("when_any", [])]
            if need_all and not all(d in deps for d in need_all):
                continue
            if need_any and not any(d in deps for d in need_any):
                continue
            pat = re.compile(e["expect"])
            if not any(pat.search(f) for f in mine):
                out.append({"area": a["path"], "because": need_all or [d for d in need_any if d in deps],
                            "expected": e["expect_label"], "why": e["why"], "source": e.get("source", "")})
    return out
