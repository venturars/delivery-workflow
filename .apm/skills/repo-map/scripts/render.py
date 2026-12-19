#!/usr/bin/env python3
"""Validate <repo>/.repo-map/map.json and render it into .repo-map/index.html.

Standard library only. Usage:
    python3 render.py <repo-root> [--map PATH] [--out PATH]
    python3 render.py <repo-root> --change        # .repo-map/change.json -> .repo-map/change.html

Exit 0: page written. Exit 1: problems found (listed); nothing is written.
Every ref ("path", "path:line", "path:start-end") must point at a real file and
real lines. The same check runs on file:line mentions inside prose.
"""
from __future__ import annotations

import argparse
import json
import linecache
import random
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import graph  # noqa: E402

TEMPLATE = Path(__file__).resolve().parent.parent / "assets" / "template.html"
REF_RE = re.compile(r"^(?P<path>[^:]+?)(?::(?P<start>\d+)(?:-(?P<end>\d+))?)?$")
# file:line inside prose; only known source/doc extensions, so "api.example.com:443" is not a ref
REF_EXTS = (
    "py|pyi|ipynb|ts|tsx|mts|cts|js|jsx|mjs|cjs|go|rs|java|kt|kts|rb|php|cs|swift|c|h|cc|cpp|hpp|scala|ex|exs|"
    "dart|lua|sh|bash|zsh|sql|prisma|graphql|gql|proto|vue|svelte|astro|html|css|scss|md|mdx|yaml|yml|toml|json|"
    "txt|cfg|ini|env\\.example|lock"
)
PROSE_REF_RE = re.compile(rf"(?<![\w/.:@-])((?:[\w.-]+/)*[\w.-]+\.(?:{REF_EXTS})):(\d+)(?:-(\d+))?\b")
REQUIRED = {
    "meta": dict, "overview": dict, "files": list, "flows": list, "glossary": list,
    "reading_order": list, "exercises": list, "quiz": list,
}


class Checker:
    def __init__(self, root: Path):
        self.root = root
        self.errors: list[str] = []
        self.warnings: list[str] = []
        self._lines: dict[str, int | None] = {}
        self._all: list[str] | None = None
        self.refs_checked = 0

    def same_name(self, name: str) -> list[str]:
        """Repo files with this file name, to suggest the full path for a bare `name.ext:line`."""
        if self._all is None:
            try:
                out = subprocess.run(["git", "ls-files", "--cached", "--others", "--exclude-standard"], cwd=self.root,
                                     capture_output=True, text=True, check=True).stdout
                self._all = out.splitlines()
            except (subprocess.CalledProcessError, FileNotFoundError):
                self._all = [p.relative_to(self.root).as_posix() for p in self.root.rglob(name)]
        return [p for p in self._all if p.rsplit("/", 1)[-1] == name]

    def line_count(self, rel: str) -> int | None:
        if rel not in self._lines:
            p = (self.root / rel).resolve()
            if not p.is_relative_to(self.root) or not p.is_file():
                self._lines[rel] = None
            else:
                with p.open("rb") as fh:
                    self._lines[rel] = sum(1 for _ in fh)
        return self._lines[rel]

    def check_ref(self, ref: str, where: str) -> None:
        self.refs_checked += 1
        if not isinstance(ref, str):
            self.errors.append(f"{where}: ref must be a string, got {ref!r}")
            return
        m = REF_RE.match(ref.strip())
        if not m:
            self.errors.append(f"{where}: unreadable ref {ref!r}")
            return
        path, start, end = m["path"], m["start"], m["end"]
        n = self.line_count(path)
        if n is None:
            hint = ""
            if "/" not in path:
                same = self.same_name(path)
                hint = (f" (did you mean {same[0]}? refs need the path from the repo root)" if len(same) == 1 else
                        f" ({len(same)} files have this name: write the full path from the repo root)" if same else "")
            self.errors.append(f"{where}: file not found: {path}{hint}")
            return
        if start:
            s, e = int(start), int(end or start)
            if s < 1 or e > n or e < s:
                self.errors.append(f"{where}: {ref} is outside the file ({path} has {n} lines)")

    def check_anchor(self, name: str, ref: str, where: str) -> None:
        """A named thing's ref must land on (or just above) a line that mentions the name.
        Catches refs that drifted after the code moved."""
        m = REF_RE.match(ref.strip()) if isinstance(ref, str) else None
        if not m or not m["start"] or self.line_count(m["path"]) is None:
            return
        # any identifier in the name may anchor it ("websiteRouter.post", "GET /api/websites", "Foo (bar)")
        tokens = [t for t in re.findall(r"[A-Za-z_$][\w$]*", name) if len(t) > 1]
        if not tokens:
            return
        token = "|".join(re.escape(t) for t in tokens)
        start = int(m["start"])
        window = [linecache.getline(str(self.root / m["path"]), i) for i in range(start, start + 4)]
        if not any(re.search(rf"(?<![\w$])({token})(?![\w$])", l, re.I) for l in window):
            self.errors.append(f"{where}: {ref} does not mention {name!r} (line drifted? use survey --query file)")

    def walk(self, node, where: str) -> None:
        if isinstance(node, dict):
            if isinstance(node.get("name"), str) and node.get("ref"):
                self.check_anchor(node["name"], node["ref"], f"{where}.ref")
            for k, v in node.items():
                here = f"{where}.{k}"
                if k == "ref" and v:
                    self.check_ref(v, here)
                elif k == "refs":
                    if not isinstance(v, list):
                        self.errors.append(f"{here}: refs must be a list")
                    else:
                        for i, r in enumerate(v):
                            self.check_ref(r, f"{here}[{i}]")
                elif k in ("path", "uses", "used_by") and where.startswith("$.files"):
                    for p in v if isinstance(v, list) else [v]:
                        if self.line_count(p) is None:
                            self.errors.append(f"{here}: file not found: {p}")
                elif k in ("commit", "previous_commit", "commits", "generated"):
                    continue
                else:
                    self.walk(v, here)
        elif isinstance(node, list):
            for i, v in enumerate(node):
                self.walk(v, f"{where}[{i}]")
        elif isinstance(node, str):
            for m in PROSE_REF_RE.finditer(node):
                self.check_ref(m.group(0), f"{where} (in text)")


def structural(data: dict, chk: Checker) -> None:
    for key, typ in REQUIRED.items():
        if not isinstance(data.get(key), typ) or not data.get(key):
            chk.errors.append(f"$.{key}: required ({typ.__name__}, non-empty)")
    meta = data.get("meta") or {}
    for k in ("title", "one_liner", "commit"):
        if not meta.get(k):
            chk.errors.append(f"$.meta.{k}: required")
    if not (data.get("overview") or {}).get("what_it_does"):
        chk.errors.append("$.overview.what_it_does: required")
    layer_ids = {l.get("id") for l in data.get("layers") or []}
    for i, f in enumerate(data.get("files") or []):
        if not f.get("path") or not f.get("job"):
            chk.errors.append(f"$.files[{i}]: needs path and job")
        if layer_ids and f.get("layer") not in layer_ids:
            chk.warnings.append(f"$.files[{i}] ({f.get('path')}): layer {f.get('layer')!r} is not in $.layers")
    for i, fl in enumerate(data.get("flows") or []):
        if not fl.get("title") or not fl.get("stops"):
            chk.errors.append(f"$.flows[{i}]: needs title and stops")
        for j, st in enumerate(fl.get("stops") or []):
            if not st.get("title") or not st.get("what"):
                chk.errors.append(f"$.flows[{i}].stops[{j}]: needs title and what")
            what = st.get("what")
            n_facts = len(what) if isinstance(what, list) else len(re.findall(r"[.!?](?:\s|$)", what or "")) or 1
            thin = []
            if n_facts < 2:
                thin.append("fewer than 2 bullets in what")
            if not (st.get("in") or st.get("out")):
                thin.append("no in/out for the stop")
            if not st.get("functions"):
                thin.append("no functions")
            if not st.get("on_fail"):
                thin.append("no on_fail")
            for b in what if isinstance(what, list) else []:
                text = b.get("text", "") if isinstance(b, dict) else str(b)
                if len(text.split()) > 40:
                    chk.warnings.append(f"$.flows[{i}].stops[{j}] ({st.get('title')}): long bullet ({len(text.split())} words): split it")
            if thin:
                chk.warnings.append(f"$.flows[{i}].stops[{j}] ({st.get('title')}): thin stop: {', '.join(thin)}")
            if not st.get("refs") and not any(fn.get("ref") for fn in st.get("functions") or []):
                chk.errors.append(f"$.flows[{i}].stops[{j}] ({st.get('title')}): no ref; every stop must point at code")
    for i, o in enumerate(data.get("other_flows") or []):
        if not o.get("title") or not o.get("ref"):
            chk.errors.append(f"$.other_flows[{i}]: needs title and ref (where the flow starts)")
    for i, q in enumerate(data.get("quiz") or []):
        opts = q.get("options") or []
        if not q.get("q") or len(opts) < 2:
            chk.errors.append(f"$.quiz[{i}]: needs q and at least 2 options")
        if not isinstance(q.get("answer"), int) or not 0 <= q["answer"] < len(opts):
            chk.errors.append(f"$.quiz[{i}]: answer must be an index into options")
    for i, g in enumerate(data.get("glossary") or []):
        if not g.get("term") or not g.get("why_here"):
            chk.warnings.append(f"$.glossary[{i}] ({g.get('term')}): missing term or why_here")


def structural_change(data: dict, chk: Checker, survey_path: Path) -> None:
    """The "explain my changes" page (change.json). Same ref rules as the full map."""
    if data.get("kind") != "change":
        chk.errors.append('$.kind: must be "change"')
    meta = data.get("meta") or {}
    for k in ("title", "one_liner", "commit"):
        if not meta.get(k):
            chk.errors.append(f"$.meta.{k}: required")
    if not (data.get("range") or {}).get("line"):
        chk.errors.append("$.range.line: required (copy it from change-survey.json: what was compared)")
    if not (data.get("summary") or {}).get("what"):
        chk.errors.append("$.summary.what: required")
    items = data.get("items")
    if not isinstance(items, list) or not items:
        chk.errors.append("$.items: required (list, non-empty): one entry per change")
    covered: set[str] = set()
    for i, it in enumerate(items or []):
        if not it.get("title") or not it.get("what"):
            chk.errors.append(f"$.items[{i}]: needs title and what")
        if it.get("block", "committed") not in ("committed", "uncommitted", "both"):
            chk.errors.append(f"$.items[{i}].block: must be committed, uncommitted or both")
        if not it.get("refs") and not any(fn.get("ref") for fn in it.get("functions") or []) and not it.get("removed"):
            chk.errors.append(f"$.items[{i}] ({it.get('title')}): no ref; point at the new lines, or set removed: true for deleted code")
        covered |= set(it.get("files") or [])
    for i, q in enumerate(data.get("ask_yourself") or []):
        if not (q.get("q") if isinstance(q, dict) else q):
            chk.errors.append(f"$.ask_yourself[{i}]: needs q")
    if survey_path.exists():
        sv = json.loads(survey_path.read_text())
        if sv.get("range", {}).get("merge_base") and meta.get("commit") and \
                sv["range"].get("head_sha") and not sv["range"]["head_sha"].startswith(meta["commit"][:7]):
            chk.warnings.append("meta.commit is not the HEAD the change survey was made at: run changes.py again")
        known = {f["path"] for f in sv.get("files", [])}
        for i, it in enumerate(items or []):
            for f in it.get("files") or []:
                if f not in known:
                    chk.warnings.append(f"$.items[{i}].files: {f} is not in the change survey (typo, or the work moved on: run changes.py again)")
        missing = sorted(known - covered)
        if missing:
            chk.warnings.append(f"{len(missing)} changed file(s) are not mentioned in any item: " + ", ".join(missing[:8])
                                + (" ..." if len(missing) > 8 else "") + " (group small files into one item, but do not skip them)")
        for l in sv.get("leads", []):
            if l["kind"] in ("auth", "rls") and not any(l["ref"].split(":")[0] in " ".join(d.get("refs", [])) for d in data.get("double_check") or []):
                chk.warnings.append(f"lead not addressed in double_check: [{l['kind']}] {l['text'][:90]}")


SECRET_PATTERNS = [
    (r"sk-[A-Za-z0-9_-]{20,}", "an OpenAI-style API key"),
    (r"ghp_[A-Za-z0-9]{30,}", "a GitHub token"),
    (r"github_pat_[A-Za-z0-9_]{20,}", "a GitHub fine-grained token"),
    (r"AKIA[0-9A-Z]{16}", "an AWS access key id"),
    (r"-----BEGIN [A-Z ]*PRIVATE KEY-----", "a private key block"),
    (r"xox[baprs]-[A-Za-z0-9-]{10,}", "a Slack token"),
    (r"AIza[0-9A-Za-z_-]{35}", "a Google API key"),
]


def secret_warnings(text: str) -> list[str]:
    """Obvious secret patterns in the map's text (the idea comes from Repomix's security check).

    A warning, not an error: documentation may legitimately mention a pattern
    shape. The agent must look and either remove the secret or make the warning
    clearly safe (e.g. a redacted example), never ignore it.
    """
    return [f"possible secret in the map ({why}); remove or redact it - secrets never go into a map"
            for pat, why in SECRET_PATTERNS if re.search(pat, text)]


def shuffle_quiz_options(data: dict) -> None:
    """Re-place each quiz answer for the page.

    Models put the correct option in the middle of a list far more often than chance
    (a real map had 10/10 answers at option 2 or 3 of 4), and a reader learns to pick
    by position instead of understanding. Shuffle each question's options, seeded by
    the question text so the page is the same on every re-render; map.json keeps the
    order the agent wrote, and the answer index moves with its option.
    """
    for q in data.get("quiz") or []:
        opts = q.get("options") or []
        ans = q.get("answer")
        if len(opts) < 2 or not isinstance(ans, int):
            continue
        order = list(range(len(opts)))
        random.Random(f"quiz:{q.get('q', '')}").shuffle(order)
        q["options"] = [opts[i] for i in order]
        q["answer"] = order.index(ans)


def write_layers_mmd(out_dir: Path, data: dict) -> Path | None:
    """The layer diagram as Mermaid text. We generate text only; nothing here renders it."""
    layers = data.get("layers") or []
    edges = data.get("layer_edges") or []
    if not layers or not edges:
        return None
    counts: dict[str, int] = {}
    for f in data.get("files") or []:
        if f.get("layer"):
            counts[f["layer"]] = counts.get(f["layer"], 0) + 1
    nid = lambda x: re.sub(r"\W", "", x) or "L"  # noqa: E731
    esc = lambda x: str(x).replace('"', "#quot;")  # noqa: E731
    lines = ["flowchart TD"]
    for l in layers:
        n_files = counts.get(l['id'], 0)
        t = esc(f"{l.get('name', l['id'])} · {n_files} file{'s' if n_files != 1 else ''}")
        n = nid(l["id"])
        shape = f'{n}([("{t}")])' if l.get("kind") == "entry" else f'{n}[("{t}")]' if l.get("kind") == "data" else f'{n}["{t}"]'
        lines.append(f"    {shape}")
    for e in edges:
        lines.append(f'    {nid(e["from"])} -->|"{e["count"]}"| {nid(e["to"])}')
    p = out_dir / "layers.mmd"
    p.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return p


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("root", nargs="?", default=".")
    ap.add_argument("--map")
    ap.add_argument("--out")
    ap.add_argument("--change", action="store_true", help="render .repo-map/change.json (explain my changes)")
    ns = ap.parse_args()
    root = Path(ns.root).resolve()
    default_name = "change" if ns.change else "map"
    map_path = Path(ns.map) if ns.map else root / ".repo-map" / f"{default_name}.json"
    out = Path(ns.out) if ns.out else map_path.parent / ("change.html" if ns.change else "index.html")

    try:
        raw = map_path.read_text(encoding="utf-8")
        data = json.loads(raw)
    except FileNotFoundError:
        print(f"map not found: {map_path}", file=sys.stderr)
        return 1
    except json.JSONDecodeError as exc:
        print(f"map.json is not valid JSON: {exc}", file=sys.stderr)
        return 1

    survey = map_path.parent / "survey.json"
    if survey.exists() and not ns.change:
        sv = json.loads(survey.read_text())
        file_graph = sv.get("index") or sv.get("python", {}).get("file_graph", {})
        for f in data.get("files") or []:
            g = file_graph.get(f.get("path"), {})
            for key in ("uses", "used_by"):
                if key not in f and g.get(key):
                    f[key] = g[key]
        # layer-to-layer edges: a computed fact, not something the agent writes
        known = {l.get("id") for l in data.get("layers") or []}
        layer_of = {f["path"]: f["layer"] for f in data.get("files") or [] if f.get("layer") in known}
        data["layer_edges"] = graph.layer_edges(layer_of, {p: g.get("uses", ()) for p, g in file_graph.items()}) if layer_of else []

    chk = Checker(root)
    chk.warnings.extend(secret_warnings(raw))
    if ns.change:
        structural_change(data, chk, map_path.parent / "change-survey.json")
    else:
        structural(data, chk)
    chk.walk(data, "$")

    for w in chk.warnings:
        print(f"warning: {w}")
    if chk.errors:
        print(f"\n{len(chk.errors)} problem(s); nothing written:", file=sys.stderr)
        for e in chk.errors:
            print(f"  - {e}", file=sys.stderr)
        return 1

    shuffle_quiz_options(data)

    payload = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")
    html = TEMPLATE.read_text(encoding="utf-8")
    title = data["meta"]["title"].replace("&", "&amp;").replace("<", "&lt;")
    html = html.replace("__TITLE__", title).replace("__MAP_DATA__", payload)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html, encoding="utf-8")
    mmd = write_layers_mmd(out.parent, data)
    if mmd:
        print(f"mermaid: {mmd} (the same layer diagram as text; GitHub renders it when pasted)")
    guesses = json.dumps(data).count('"guess": true')
    print(f"ok: {chk.refs_checked} refs checked, {guesses} marked as guess → {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
