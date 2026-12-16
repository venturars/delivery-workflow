"""Servidor MCP docs-rag: resolve_package y query_docs sobre el índice local del proyecto.

Arranca siempre, aunque no haya índice, y sin cargar modelos: Ollama, Qdrant y el reordenador
se cargan en la primera consulta. Ninguna herramienta indexa.
"""

from __future__ import annotations

import argparse
import io
import os
import sys
from pathlib import Path

from mcp.server.fastmcp import FastMCP

from .lookup import DocsLookup

mcp = FastMCP("docs-rag")
_lookup: DocsLookup | None = None


def _initial_root(argument: str | None) -> Path:
    # Cursor pasa --root ${workspaceFolder}; si la variable no se sustituye, se usa el directorio de trabajo.
    if argument and "${" not in argument:
        return Path(argument)
    return Path(os.environ.get("DOCS_RAG_ROOT") or os.getcwd())


@mcp.tool()
def resolve_package(name: str) -> dict:
    """Finds a package, a runtime or the project itself in this project's documentation index.

    The project's own docs are indexed as project:<folder name>. Returns each match with its id
    (ecosystem:package), the indexed version, the documentation type and the filters that
    query_docs accepts. If it has no documentation, says why.
    Call it before query_docs.
    """
    return _lookup.resolve_package(name)


@mcp.tool()
def query_docs(package: str, question: str, filters: dict | None = None, k: int = 4) -> dict:
    """Chunks of the official documentation of that package, in the version the project uses.

    package: the id that resolve_package returns (ecosystem:package; project:<folder name> for the
    project's own docs). question: in English, one per API decision and with the exact API name.
    filters: optional, only the ones resolve_package returned (for example {"symbols":
    "asyncio.timeout"} or {"deprecated": false}).
    Each result carries source and lines (first and last line of the chunk), so you can read exactly
    that range of the file. For .rst files of the project package lines is null (the indexed text is a
    conversion, not the file): locate the passage with grep -n on source. For the project package, a result with stale: true means the file changed
    after indexing: read the current file around that heading instead of trusting the text. A file
    deleted after indexing is left out of the results and notes says so.
    Check that the first chunk names the API you asked about; if not, ask again with the exact name.
    """
    return _lookup.query_docs(package, question, filters, k)


def _detach_stdin() -> None:
    """En Windows, mientras el transporte MCP tiene una lectura pendiente en la tubería de stdin, cargar
    una DLL (numpy, torch) en otro hilo se bloquea hasta que llega el siguiente mensaje. El transporte
    lee de una copia de stdin y el descriptor 0 pasa a NUL, así la carga diferida de los modelos no se cuelga."""
    if sys.platform != "win32":
        return
    duplicate = os.dup(0)
    nul = os.open(os.devnull, os.O_RDONLY)
    os.dup2(nul, 0)
    os.close(nul)
    sys.stdin = io.TextIOWrapper(io.BufferedReader(io.FileIO(duplicate, "rb")), encoding="utf-8")


def main() -> None:
    global _lookup
    parser = argparse.ArgumentParser(description="Servidor MCP de documentación local (docs-rag).")
    parser.add_argument("--root", help="Carpeta del proyecto. Por defecto, el directorio de trabajo.")
    args = parser.parse_args()
    _lookup = DocsLookup(_initial_root(args.root))
    _detach_stdin()
    mcp.run()


if __name__ == "__main__":
    main()
