#!/usr/bin/env python3
"""Graph facts computed from the survey's file graph (uses / used_by).

This is the facts layer, not prose: pure functions, standard library only, no
state. survey.py uses them for the centrality slice; render.py uses them for
the layer diagram. The same functions would serve any other consumer of the
survey (the idea of ranking files by references comes from Aider's repo map;
this is an independent implementation).
"""
from __future__ import annotations


def pagerank(uses: dict, d: float = 0.85, rounds: int = 30) -> dict[str, float]:
    """PageRank over the file graph: a file is important when important files use it.

    `uses` maps file -> files it uses (set or list). Returns file -> score.
    Self-edges are ignored: a file citing itself would otherwise feed its own
    rank and float to the top of the list.
    """
    norm = {a: {b for b in bs if b != a} for a, bs in (uses or {}).items()}
    norm = {a: bs for a, bs in norm.items() if bs}
    nodes = set(norm) | {b for bs in norm.values() for b in bs}
    if not nodes:
        return {}
    incoming: dict[str, list[str]] = {n: [] for n in nodes}
    for a, bs in norm.items():
        for b in bs:
            incoming.setdefault(b, []).append(a)
    rank = {n: 1 / len(nodes) for n in nodes}
    for _ in range(rounds):
        rank = {n: (1 - d) / len(nodes) + d * sum(rank[a] / len(norm[a]) for a in incoming.get(n, ()) if a in norm)
                for n in nodes}
    return rank


def top_central(uses: dict, used_by: dict, n: int = 15) -> list[dict]:
    """The most central files, as a compact query slice: file, score, how many use it."""
    scores = pagerank(uses)
    out = []
    for f, s in sorted(scores.items(), key=lambda kv: -kv[1])[:n]:
        out.append({"file": f, "score": round(s, 4), "used_by_files": len(used_by.get(f, ()) or ())})
    return out


def layer_edges(layer_of: dict, uses: dict) -> list[dict]:
    """Aggregate the file graph into layer-to-layer edges.

    `layer_of` maps file -> layer id (the map's judgement); `uses` is the
    survey's file graph. An edge counts the distinct files of layer A that use
    files of layer B. Files without a layer and self-edges are left out.
    """
    srcs: dict[tuple, set] = {}
    examples: dict[tuple, list[str]] = {}
    for a, bs in (uses or {}).items():
        la = layer_of.get(a)
        if not la:
            continue
        for b in bs:
            lb = layer_of.get(b)
            if not lb or lb == la:
                continue
            k = (la, lb)
            srcs.setdefault(k, set()).add(a)
            ex = examples.setdefault(k, [])
            if len(ex) < 3 and f"{a} → {b}" not in ex:
                ex.append(f"{a} → {b}")
    return [{"from": a, "to": b, "count": len(v), "examples": examples.get((a, b), [])}
            for (a, b), v in sorted(srcs.items(), key=lambda kv: (-len(kv[1]), kv[0]))]
