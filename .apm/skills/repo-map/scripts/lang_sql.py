"""Database schema reader for repo-map: SQL files (migrations, schema dumps) and Prisma schemas.

Standard library only. Reads files in name order (migrations are applied that way) and
replays the statements it understands into one picture per table: columns (type, default,
not null, unique, references), unique constraints and indexes, row-level security (RLS),
policies, grants and triggers. Statements it does not understand are counted, not guessed.
Each fact carries the file:line where it was declared, so the map can cite it.
"""
from __future__ import annotations

import re
from pathlib import Path

NAME = r'(?:"[^"]+"|[\w$]+)'
QNAME = rf"(?:{NAME}\.)?({NAME})"


def _unq(name: str) -> str:
    return name.strip().strip('"').strip("`")


def _blank_comments(text: str) -> str:
    """Replace comments with spaces (newlines kept, so line numbers stay right)."""
    out, i, n = [], 0, len(text)
    while i < n:
        c = text[i]
        if text.startswith("--", i):
            j = text.find("\n", i)
            j = n if j < 0 else j
            out.append(" " * (j - i))
            i = j
        elif text.startswith("/*", i):
            j = text.find("*/", i + 2)
            j = n if j < 0 else j + 2
            out.append(re.sub(r"[^\n]", " ", text[i:j]))
            i = j
        elif c == "'":
            j = i + 1
            while j < n and not (text[j] == "'" and not text.startswith("''", j)):
                j += 2 if text.startswith("''", j) else 1
            out.append(text[i:j + 1])
            i = j + 1
        elif c == "$":
            m = re.match(r"\$[A-Za-z_]*\$", text[i:])
            if m:
                tag = m.group(0)
                j = text.find(tag, i + len(tag))
                j = n if j < 0 else j + len(tag)
                out.append(text[i:j])
                i = j
            else:
                out.append(c)
                i += 1
        else:
            out.append(c)
            i += 1
    return "".join(out)


def statements(text: str) -> list[tuple[int, str]]:
    """(start line, statement) pairs, split on ; outside quotes and $$ bodies."""
    text = _blank_comments(text)
    out, start, i, n = [], 0, 0, len(text)
    while i < n:
        c = text[i]
        if c == "'":
            j = i + 1
            while j < n and not (text[j] == "'" and not text.startswith("''", j)):
                j += 2 if text.startswith("''", j) else 1
            i = j + 1
            continue
        if c == "$":
            m = re.match(r"\$[A-Za-z_]*\$", text[i:])
            if m:
                j = text.find(m.group(0), i + len(m.group(0)))
                i = n if j < 0 else j + len(m.group(0))
                continue
        if c == ";":
            stmt = text[start:i]
            if stmt.strip():
                lead = len(stmt) - len(stmt.lstrip())
                out.append((text.count("\n", 0, start + lead) + 1, stmt.strip()))
            start = i + 1
        i += 1
    if text[start:].strip():
        stmt = text[start:]
        lead = len(stmt) - len(stmt.lstrip())
        out.append((text.count("\n", 0, start + lead) + 1, stmt.strip()))
    return out


def _split_top(body: str) -> list[tuple[int, str]]:
    """Split on commas at paren depth 0; returns (offset, part)."""
    parts, depth, start, q = [], 0, 0, None
    for i, c in enumerate(body):
        if q:
            if c == q:
                q = None
            continue
        if c in "'\"":
            q = c
        elif c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
        elif c == "," and depth == 0:
            parts.append((start, body[start:i]))
            start = i + 1
    parts.append((start, body[start:]))
    return [(o + len(p) - len(p.lstrip()), p.strip()) for o, p in parts if p.strip()]


def _paren_body(stmt: str, open_at: int) -> str:
    depth = 0
    for i in range(open_at, len(stmt)):
        if stmt[i] == "(":
            depth += 1
        elif stmt[i] == ")":
            depth -= 1
            if depth == 0:
                return stmt[open_at + 1:i]
    return stmt[open_at + 1:]


COL_STOP = r"(?=\s+(?:not\s+null|null|primary\s+key|unique|references|check|constraint|generated|default|collate)\b|$)"


def _column(text: str, ref: str) -> dict:
    m = re.match(rf"({NAME})\s+(.*)$", text, re.S)
    name, rest = _unq(m.group(1)), m.group(2) if m else ""
    col = {"name": name, "ref": ref}
    t = re.match(rf"(.+?){COL_STOP}", rest, re.I | re.S)
    col["type"] = re.sub(r"\s+", " ", (t.group(1) if t else rest)).strip()
    d = re.search(rf"\bdefault\s+(.+?){COL_STOP}", rest, re.I | re.S)
    if d:
        col["default"] = re.sub(r"\s+", " ", d.group(1)).strip()
    if re.search(r"\bnot\s+null\b", rest, re.I):
        col["not_null"] = True
    if re.search(r"\bprimary\s+key\b", rest, re.I):
        col["primary_key"] = True
    if re.search(r"\bunique\b", rest, re.I):
        col["unique"] = True
    r = re.search(rf"\breferences\s+{QNAME}(?:\s*\(([^)]*)\))?(.*)", rest, re.I | re.S)
    if r:
        col["references"] = _unq(r.group(1)) + (f"({r.group(2).strip()})" if r.group(2) else "")
        od = re.search(r"\bon\s+delete\s+(cascade|set\s+null|set\s+default|restrict|no\s+action)", r.group(3), re.I)
        if od:
            col["on_delete"] = od.group(1).lower()
    return col


def _constraint(text: str, ref: str) -> dict | None:
    name = re.match(rf"constraint\s+({NAME})\s+", text, re.I)
    body = text[name.end():] if name else text
    m = re.match(r"(primary\s+key|unique|foreign\s+key|check)\s*(?:nulls\s+not\s+distinct\s*)?\(([^)]*)\)(.*)", body, re.I | re.S)
    if not m:
        return None
    out = {"kind": re.sub(r"\s+", " ", m.group(1).lower()), "columns": [_unq(c) for c in m.group(2).split(",")], "ref": ref}
    if name:
        out["name"] = _unq(name.group(1))
    if out["kind"] == "check":
        out["expr"] = re.sub(r"\s+", " ", m.group(2)).strip()
        out.pop("columns")
    r = re.search(rf"references\s+{QNAME}", m.group(3), re.I)
    if r:
        out["references"] = _unq(r.group(1))
    return out


def _autoname(table: str, c: dict) -> None:
    """PostgreSQL's default name for an unnamed constraint, so a later DROP CONSTRAINT can find it."""
    if "name" not in c and c.get("columns"):
        suffix = {"unique": "key", "primary key": "pkey", "foreign key": "fkey"}.get(c["kind"])
        if suffix:
            c["name"] = f"{table}_{'_'.join(c['columns'])}_{suffix}" if suffix != "pkey" else f"{table}_pkey"
            c["auto_named"] = True


def read_sql(root: Path, files: list[str], schema: dict) -> None:
    tables, other = schema["tables"], schema
    for rel in sorted(files, key=lambda r: (Path(r).name, r)):
        try:
            text = (root / rel).read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for line, st in statements(text):
            ref = f"{rel}:{line}"
            flat = re.sub(r"\s+", " ", st)

            def at(offset: int) -> str:
                return f"{rel}:{line + st.count(chr(10), 0, offset)}"

            def table(name: str) -> dict:
                return tables.setdefault(_unq(name), {"ref": None, "columns": [], "constraints": [], "indexes": [],
                                                      "rls": False, "policies": [], "grants": [], "triggers": []})
            m = re.match(rf"create\s+(?:(?:global\s+|local\s+)?(?:temp|temporary|unlogged)\s+)?table\s+(?:if\s+not\s+exists\s+)?{QNAME}\s*\(", st, re.I)
            if m:
                t = table(m.group(1))
                t["ref"] = t["ref"] or ref
                open_at = m.end() - 1
                body = _paren_body(st, open_at)
                for off, part in _split_top(body):
                    pref = at(open_at + 1 + off)
                    if re.match(r"(constraint|primary\s+key|unique|foreign\s+key|check|exclude|like)\b", part, re.I):
                        c = _constraint(part, pref)
                        if c:
                            _autoname(_unq(m.group(1)), c)
                            t["constraints"].append(c)
                    else:
                        t["columns"].append(_column(part, pref))
                continue
            m = re.match(rf"alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?{QNAME}\s+(.*)$", st, re.I | re.S)
            if m:
                t = table(m.group(1))
                rest_at = m.start(2)
                for off, part in _split_top(m.group(2)):
                    pref = at(rest_at + off)
                    p = re.sub(r"\s+", " ", part)
                    if re.match(r"enable row level security", p, re.I):
                        t["rls"] = pref
                    elif re.match(r"disable row level security", p, re.I):
                        t["rls"] = False
                    elif re.match(r"force row level security", p, re.I):
                        t["rls_forced"] = pref
                    elif (a := re.match(r"add\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?(?!constraint\b|primary\b|unique\b|foreign\b|check\b)(.*)$", part, re.I | re.S)):
                        col = _column(a.group(1), pref)
                        t["columns"] = [c for c in t["columns"] if c["name"] != col["name"]] + [col]
                    elif (a := re.match(r"add\s+(.*)$", part, re.I | re.S)):
                        c = _constraint(a.group(1), pref)
                        if c:
                            _autoname(_unq(m.group(1)), c)
                            t["constraints"].append(c)
                    elif (a := re.match(rf"drop\s+(?:column\s+)?(?:if\s+exists\s+)?({NAME})", p, re.I)) and not re.match(r"drop\s+constraint", p, re.I):
                        t["columns"] = [c for c in t["columns"] if c["name"] != _unq(a.group(1))]
                    elif (a := re.match(rf"drop\s+constraint\s+(?:if\s+exists\s+)?({NAME})", p, re.I)):
                        gone = _unq(a.group(1))
                        t["constraints"] = [c for c in t["constraints"] if c.get("name") != gone]
                        for col in t["columns"]:  # inline `unique` gets the name <table>_<column>_key
                            if col.get("unique") and gone == f"{_unq(m.group(1))}_{col['name']}_key":
                                col.pop("unique")
                    elif (a := re.match(rf"alter\s+(?:column\s+)?({NAME})\s+(.*)$", p, re.I)):
                        col = next((c for c in t["columns"] if c["name"] == _unq(a.group(1))), None)
                        if col:
                            act = a.group(2)
                            if (d := re.match(r"set default (.+)$", act, re.I)):
                                col["default"] = d.group(1).strip()
                            elif re.match(r"drop default", act, re.I):
                                col.pop("default", None)
                            elif re.match(r"set not null", act, re.I):
                                col["not_null"] = True
                            elif re.match(r"drop not null", act, re.I):
                                col.pop("not_null", None)
                            elif (d := re.match(r"(?:set data )?type (.+?)(?: using .*)?$", act, re.I)):
                                col["type"] = d.group(1).strip()
                            col.setdefault("changed_at", []).append(pref)
                continue
            m = re.match(rf"create\s+(unique\s+)?index\s+(?:concurrently\s+)?(?:if\s+not\s+exists\s+)?({NAME})?\s*on\s+(?:only\s+)?{QNAME}\s*(?:using\s+\w+\s*)?\(", flat, re.I)
            if m:
                cols = _paren_body(flat, m.end() - 1)
                where = re.search(r"\)\s*where\s+(.+)$", flat[m.end():], re.I)
                table(m.group(3))["indexes"].append({
                    "name": _unq(m.group(2) or ""), "unique": bool(m.group(1)), "columns": cols.strip(), "ref": ref,
                    **({"where": where.group(1).strip()} if where else {})})
                continue
            m = re.match(rf"create\s+policy\s+({NAME})\s+on\s+{QNAME}(.*)$", flat, re.I)
            if m:
                rest = m.group(3)
                pol = {"name": _unq(m.group(1)), "ref": ref}
                if (a := re.search(r"\bas\s+(permissive|restrictive)\b", rest, re.I)):
                    pol["mode"] = a.group(1).lower()
                a = re.search(r"\bfor\s+(all|select|insert|update|delete)\b", rest, re.I)
                pol["for"] = a.group(1).lower() if a else "all"
                if (a := re.search(r"\bto\s+(.+?)(?=\s+using\b|\s+with\s+check\b|$)", rest, re.I)):
                    pol["to"] = a.group(1).strip()
                if (a := re.search(r"\busing\s*\(", rest, re.I)):
                    pol["using"] = _paren_body(rest, a.end() - 1).strip()
                if (a := re.search(r"\bwith\s+check\s*\(", rest, re.I)):
                    pol["with_check"] = _paren_body(rest, a.end() - 1).strip()
                t = table(m.group(2))
                t["policies"] = [p for p in t["policies"] if p["name"] != pol["name"]] + [pol]
                continue
            m = re.match(rf"drop\s+policy\s+(?:if\s+exists\s+)?({NAME})\s+on\s+{QNAME}", flat, re.I)
            if m:
                t = table(m.group(2))
                t["policies"] = [p for p in t["policies"] if p["name"] != _unq(m.group(1))]
                continue
            m = re.match(rf"comment\s+on\s+(table|column)\s+{QNAME}(?:\.({NAME}))?\s+is\s+'((?:[^']|'')*)'", flat, re.I)
            if m:
                kind, first, second, text_ = m.groups()
                if kind.lower() == "table":
                    table(second or first)["comment"] = text_.replace("''", "'")
                else:  # column: [schema.]table.column
                    col = next((c for c in table(first)["columns"] if c["name"] == _unq(second or "")), None)
                    if col:
                        col["comment"] = text_.replace("''", "'")
                continue
            m = re.match(rf"drop\s+table\s+(?:if\s+exists\s+)?{QNAME}", flat, re.I)
            if m:
                tables.pop(_unq(m.group(1)), None)
                continue
            m = re.match(rf"grant\s+(.+?)\s+on\s+(?:table\s+)?((?:{QNAME}\s*,?\s*)+)\s+to\s+(.+)$", flat, re.I)
            if m and not re.match(r"(all\s+)?(functions|sequences|schema|tables in)", m.group(2), re.I):
                for name in re.findall(QNAME, m.group(2)):
                    if name.lower() not in ("all", "in", "schema"):
                        table(name)["grants"].append({"what": m.group(1).strip(), "to": m.group(4).strip(), "ref": ref})
                continue
            m = re.match(rf"create\s+(?:or\s+replace\s+)?(?:constraint\s+)?trigger\s+({NAME})\s+(.+?)\s+on\s+{QNAME}(.*)$", flat, re.I)
            if m:
                fn = re.search(rf"execute\s+(?:function|procedure)\s+{QNAME}", m.group(4), re.I)
                table(m.group(3))["triggers"].append({"name": _unq(m.group(1)), "when": m.group(2).strip(),
                                                       "calls": _unq(fn.group(1)) if fn else None, "ref": ref})
                continue
            m = re.match(rf"create\s+(?:or\s+replace\s+)?function\s+{QNAME}\s*\(", flat, re.I)
            if m:
                other["functions"] = [f for f in other["functions"] if f["name"] != _unq(m.group(1))] + [{
                    "name": _unq(m.group(1)), "ref": ref,
                    **({"security_definer": True} if re.search(r"security\s+definer", flat, re.I) else {})}]
                continue
            m = re.match(rf"create\s+(?:type|domain)\s+{QNAME}\s+as\s+enum\s*\((.*?)\)", flat, re.I)
            if m:
                other["enums"][_unq(m.group(1))] = {"values": [v.strip().strip("'") for v in m.group(2).split(",")], "ref": ref}
                continue
            if re.match(r"(create|alter|drop|grant|revoke|comment)\b", flat, re.I):
                other["skipped"] += 1
        other["files"].append(rel)


PRISMA_FIELD = re.compile(r"^\s*(\w+)\s+([\w\[\]?]+)(.*)$")


def read_prisma(root: Path, files: list[str], schema: dict) -> None:
    for rel in files:
        try:
            lines = (root / rel).read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        cur = None
        for i, line in enumerate(lines, 1):
            code = line.split("//")[0]
            if (m := re.match(r"^\s*(model|enum)\s+(\w+)\s*\{", code)):
                kind, name = m.groups()
                if kind == "model":
                    cur = schema["tables"].setdefault(name, {"ref": f"{rel}:{i}", "columns": [], "constraints": [],
                                                             "indexes": [], "rls": False, "policies": [], "grants": [], "triggers": []})
                    cur["source"] = "prisma"
                else:
                    cur = None
                    vals = []
                    for l in lines[i:]:
                        if "}" in l:
                            break
                        if l.strip() and not l.strip().startswith("//"):
                            vals.append(l.split()[0])
                    schema["enums"][name] = {"values": vals, "ref": f"{rel}:{i}"}
                continue
            if cur is None:
                continue
            if code.strip().startswith("}"):
                cur = None
                continue
            ref = f"{rel}:{i}"
            if (m := re.match(r"^\s*@@(unique|index|id)\s*\(\s*\[([^\]]*)\]", code)):
                kind = {"unique": "unique", "id": "primary key"}.get(m.group(1))
                cols = [c.strip() for c in m.group(2).split(",")]
                if kind:
                    cur["constraints"].append({"kind": kind, "columns": cols, "ref": ref})
                else:
                    cur["indexes"].append({"name": "", "unique": False, "columns": ", ".join(cols), "ref": ref})
                continue
            if (m := PRISMA_FIELD.match(code)) and not code.strip().startswith("@@"):
                name, typ, rest = m.groups()
                col = {"name": name, "type": typ, "ref": ref}
                if not typ.endswith("?") and not typ.endswith("[]"):
                    col["not_null"] = True
                if (d := re.search(r"@default\(((?:[^()]|\([^()]*\))*)\)", rest)):
                    col["default"] = d.group(1)
                if "@id" in rest:
                    col["primary_key"] = True
                if "@unique" in rest:
                    col["unique"] = True
                if (r := re.search(r"@relation\(([^)]*)\)", rest)):
                    col["relation"] = r.group(1).strip()
                    if (od := re.search(r"onDelete:\s*(\w+)", r.group(1))):
                        col["on_delete"] = od.group(1)
                cur["columns"].append(col)
        schema["files"].append(rel)


def read(root: Path, sql_files: list[str], prisma_files: list[str]) -> dict:
    schema = {"tables": {}, "enums": {}, "functions": [], "files": [], "skipped": 0}
    if sql_files:
        read_sql(root, sql_files, schema)
    if prisma_files:
        read_prisma(root, prisma_files, schema)
    for t in schema["tables"].values():
        if not t["ref"]:  # only touched here (trigger, grant): created elsewhere, e.g. Supabase's auth.users
            t["defined_elsewhere"] = True
        t["unique"] = sorted({", ".join(c["columns"]) for c in t["constraints"] if c["kind"] in ("unique", "primary key")}
                             | {c["name"] for c in t["columns"] if c.get("unique") or c.get("primary_key")}
                             | {i["columns"] + (f" WHERE {i['where']}" if i.get("where") else "") for i in t["indexes"] if i.get("unique")})
    return schema


def summary(schema: dict) -> list[dict]:
    return [{"table": name, "ref": t["ref"], "columns": len(t["columns"]), "unique": t["unique"],
             "rls": bool(t["rls"]), "policies": [f"{p['name']} ({p['for']})" for p in t["policies"]],
             **({"source": t["source"]} if t.get("source") else {}),
             **({"defined_elsewhere": True} if t.get("defined_elsewhere") else {}),
             **({"comment": t["comment"][:160]} if t.get("comment") else {})}
            for name, t in sorted(schema["tables"].items())]
