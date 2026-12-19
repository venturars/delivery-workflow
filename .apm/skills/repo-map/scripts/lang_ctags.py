"""Optional definitions reader backed by Universal Ctags (100+ languages).

Used only when a `ctags` on PATH reports "Universal Ctags" (the BSD ctags that
ships with macOS developer tools does not support the options used here).
Gives definitions only (name, kind, line, end, scope); imports and calls come
from the language readers.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

KEEP_KINDS = {
    "function", "method", "class", "struct", "interface", "trait", "enum", "type", "typedef", "alias",
    "constant", "variable", "module", "namespace", "package", "macro", "union", "record", "impl",
    "generator", "getter", "setter", "field", "member", "object", "protocol", "constructor", "func",
}
MEMBER_KINDS = {"method", "getter", "setter", "constructor", "field", "member"}


def version() -> str | None:
    exe = shutil.which("ctags")
    if not exe:
        return None
    try:
        out = subprocess.run([exe, "--version"], capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    first = out.splitlines()[0] if out else ""
    return first.split(",")[0].strip() if "Universal Ctags" in first else None


def read(root: Path, rel_paths: list[str]) -> dict[str, list[dict]]:
    """Definitions per file. Local variables inside functions are dropped."""
    if not rel_paths:
        return {}
    proc = subprocess.run(
        ["ctags", "--output-format=json", "--fields=+nezKSslp", "--extras=-F", "-f", "-", "-L", "-"],
        input="\n".join(rel_paths), cwd=root, capture_output=True, text=True, timeout=300,
    )
    out: dict[str, list[dict]] = {}
    for line in proc.stdout.splitlines():
        try:
            tag = json.loads(line)
        except json.JSONDecodeError:
            continue
        if tag.get("_type") != "tag":
            continue
        kind = (tag.get("kind") or "").lower()
        pattern = tag.get("pattern", "")
        text = re.sub(r"^/\^|\$/$", "", pattern).replace("\\/", "/")
        indented = text[:1] in (" ", "\t")
        scope = tag.get("scope")
        if kind not in KEEP_KINDS:
            continue
        # a const/variable/function that is indented and has no enclosing class is a local
        if indented and not (scope and (kind in MEMBER_KINDS or tag.get("scopeKind") in ("class", "struct", "interface", "trait", "impl", "module", "namespace", "object"))):
            continue
        if kind in ("field", "member") and tag.get("scopeKind") in ("interface", "typedef", "alias"):
            continue  # interface properties: noise for a study map
        out.setdefault(tag["path"], []).append({
            "name": tag["name"], "kind": "function" if kind == "func" else kind, "line": tag.get("line"),
            **({"end": tag["end"]} if tag.get("end") else {}),
            **({"scope": scope} if scope else {}),
            "signature": (tag.get("signature") and f"{tag['name']}{tag['signature']}") or text.strip()[:200],
            "source": "ctags",
        })
    return out
