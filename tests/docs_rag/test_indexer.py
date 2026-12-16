import json

from fakes import FakeEmbedder, FakeHttp, FakeStore

from docs_rag.indexer import drop, index_project, read_token
from docs_rag.store import text_hash

NPM = {
    "https://registry.npmjs.org/zustand/5.0.2": {"repository": {"url": "git+https://github.com/pmndrs/zustand.git"}, "gitHead": "abc"},
    "https://api.github.com/repos/pmndrs/zustand/git/trees/abc?recursive=1": {"tree": [
        {"type": "blob", "path": "docs/guides/slices.md"},
        {"type": "blob", "path": "docs/apis/create.md"},
    ]},
    "https://raw.githubusercontent.com/pmndrs/zustand/abc/docs/guides/slices.md": "# Slices\n\nSplit the store.\n\n```ts\nconst a = 1\n```\n",
    "https://raw.githubusercontent.com/pmndrs/zustand/abc/docs/apis/create.md": "# `create`\n\nCreates a store. **Deprecated** option `equalityFn`.\n",
    "https://registry.npmjs.org/zustand/5.0.3": {"repository": {"url": "git+https://github.com/pmndrs/zustand.git"}, "gitHead": "def"},
    "https://api.github.com/repos/pmndrs/zustand/git/trees/def?recursive=1": {"tree": [{"type": "blob", "path": "docs/apis/create.md"}]},
    "https://raw.githubusercontent.com/pmndrs/zustand/def/docs/apis/create.md": "# `create`\n\nCreates a store.\n",
}


def request_data(root, packages):
    folder = root / ".docs-rag"
    folder.mkdir(exist_ok=True)
    (folder / "request.json").write_text(json.dumps({"packages": packages}), encoding="utf-8")


def inventory(root):
    return json.loads((root / ".docs-rag" / "inventory.json").read_text(encoding="utf-8"))


def test_indexes_reindexes_and_deletes_only_what_changed(tmp_path):
    store, emb = FakeStore(), FakeEmbedder()
    http = FakeHttp(NPM)
    request_data(tmp_path, [{"package": "zustand", "ecosystem": "npm", "version": "5.0.2"}, {"package": "left-pad", "ecosystem": "npm", "version": "1.3.0"}])
    r = index_project(tmp_path, http=http, store=store, embedder=emb)
    assert r["indexed"] == ["npm:zustand"] and r["no_docs"][0]["package"] == "npm:left-pad"
    inv = inventory(tmp_path)
    z = inv["packages"]["npm:zustand"]
    assert z["status"] == "indexed" and z["doc_type"] == "markdown" and z["chunks"] == store.count_chunks("npm", "zustand") == 2
    assert "symbols" in z["filters"] and z["origin"].endswith("/tree/abc")
    assert inv["packages"]["npm:left-pad"]["status"] == "no_docs"
    assert (tmp_path / ".docs-rag" / "docs" / "npm_zustand" / "docs" / "apis" / "create.md").is_file()
    payload = next(p["payload"] for p in store.points.values() if p["payload"]["source"] == "docs/guides/slices.md")
    assert payload["has_code"] is True and payload["version"] == "5.0.2" and payload["heading_path"] == "Slices"

    # Sin cambios: no se descarga ni se embebe nada.
    requested_keys, calls = len(http.requested_keys), emb.calls
    r = index_project(tmp_path, http=http, store=store, embedder=emb)
    assert r["unchanged"] == ["npm:zustand", "npm:left-pad"] and r["indexed"] == r["reindexed"] == []
    assert len(http.requested_keys) == requested_keys and emb.calls == calls

    # Sube zustand y se quita left-pad: solo se reindexa zustand.
    request_data(tmp_path, [{"package": "zustand", "ecosystem": "npm", "version": "5.0.3"}])
    r = index_project(tmp_path, http=http, store=store, embedder=emb)
    assert r["reindexed"] == ["npm:zustand"] and r["deleted"] == ["npm:left-pad"]
    assert store.count_chunks("npm", "zustand") == 1
    assert {p["payload"]["version"] for p in store.points.values()} == {"5.0.3"}
    assert list(inventory(tmp_path)["packages"]) == ["npm:zustand"]


def test_no_request_stops_with_a_message(tmp_path):
    import pytest

    with pytest.raises(SystemExit, match="request.json"):
        index_project(tmp_path, http=FakeHttp({}), store=FakeStore(), embedder=FakeEmbedder())


README = "# Demo\n\nHacer cosas bien.\n"


def write_project(root):
    (root / "README.md").write_text(README, encoding="utf-8")
    (root / "docs").mkdir()
    (root / "docs" / "uno.md").write_text("# Uno\n\n" + "alpha " * 120 + "\n", encoding="utf-8")
    (root / "docs" / "dos.md").write_text("# Dos\n\n" + "beta " * 120 + "\n", encoding="utf-8")


def test_indexes_the_project_and_reindexes_only_the_changed_files(tmp_path):
    store, emb = FakeStore(), FakeEmbedder()
    write_project(tmp_path)
    files = ["README.md", "docs/uno.md", "docs/dos.md"]
    request_data(tmp_path, [{"package": "demo", "ecosystem": "project", "version": "v1", "files": files}])
    r = index_project(tmp_path, http=FakeHttp({}), store=store, embedder=emb)
    assert r["indexed"] == ["project:demo"]
    p = inventory(tmp_path)["packages"]["project:demo"]
    assert p["status"] == "indexed" and p["doc_type"] == "markdown"
    assert p["files"]["README.md"] == text_hash(README)
    assert p["chunks"] == store.count_chunks("project", "demo") == 3
    assert not (tmp_path / ".docs-rag" / "docs" / "project_demo").exists(), "los ficheros del proyecto ya están en el repo: no se copian al cache"
    readme = next(p["payload"] for p in store.points.values() if p["payload"]["source"] == "README.md")
    assert readme["lines"] == [1, 3] and readme["ecosystem"] == "project"

    # Sin cambios: no se embebe nada.
    calls = emb.calls
    r = index_project(tmp_path, http=FakeHttp({}), store=store, embedder=emb)
    assert r["unchanged"] == ["project:demo"] and r["indexed"] == r["reindexed"] == []
    assert emb.calls == calls

    # Un fichero editado y uno borrado: solo se embebe el editado y se borra el otro por fichero.
    (tmp_path / "docs" / "uno.md").write_text("# Uno\n\n" + "gamma " * 120 + "\n", encoding="utf-8")
    (tmp_path / "docs" / "dos.md").unlink()
    request_data(tmp_path, [{"package": "demo", "ecosystem": "project", "version": "v2", "files": ["README.md", "docs/uno.md"]}])
    readme_ids = {i for i, p in store.points.items() if p["payload"]["source"] == "README.md"}
    deletes = len(store.deleted_sources)
    r = index_project(tmp_path, http=FakeHttp({}), store=store, embedder=emb)
    assert r["reindexed"] == ["project:demo"]
    assert store.deleted_sources[deletes:] == [("project", "demo", "docs/dos.md"), ("project", "demo", "docs/uno.md")]
    assert readme_ids <= set(store.points), "el fichero que no cambió ni se borra ni se embebe"
    assert emb.calls == calls + 1, "solo se embebe el fichero cambiado"
    p = inventory(tmp_path)["packages"]["project:demo"]
    assert set(p["files"]) == {"README.md", "docs/uno.md"}
    assert p["files"]["docs/uno.md"] == text_hash("# Uno\n\n" + "gamma " * 120 + "\n")
    assert store.count_chunks("project", "demo") == 2 and p["chunks"] == 2


def test_a_project_left_out_of_the_request_is_deleted(tmp_path):
    store, emb = FakeStore(), FakeEmbedder()
    write_project(tmp_path)
    request_data(tmp_path, [{"package": "demo", "ecosystem": "project", "version": "v1", "files": ["README.md", "docs/uno.md", "docs/dos.md"]}])
    index_project(tmp_path, http=FakeHttp({}), store=store, embedder=emb)
    request_data(tmp_path, [])
    r = index_project(tmp_path, http=FakeHttp({}), store=store, embedder=emb)
    assert r["deleted"] == ["project:demo"]
    assert ("project", "demo") in store.deleted
    assert store.count_chunks("project", "demo") == 0
    assert "project:demo" not in inventory(tmp_path)["packages"]


def test_project_only_leaves_a_failed_dependency_alone(tmp_path):
    """--project-only no reintenta una dependencia en no_docs por un fallo de red; sin él, sí."""
    store, emb = FakeStore(), FakeEmbedder()
    # El registro de npm falla sin HTTPError (OSError): «Error al descargar la documentación…».
    http = FakeHttp({"https://registry.npmjs.org/down/1.0.0": OSError("sin red")})
    write_project(tmp_path)
    down = {"package": "down", "ecosystem": "npm", "version": "1.0.0"}
    files = ["README.md", "docs/uno.md", "docs/dos.md"]
    request_data(tmp_path, [down, {"package": "demo", "ecosystem": "project", "version": "v1", "files": files}])
    index_project(tmp_path, http=http, store=store, embedder=emb)
    entry = inventory(tmp_path)["packages"]["npm:down"]
    assert entry["status"] == "no_docs" and entry["reason"].startswith("Error al descargar")

    # Sin --project-only la dependencia caída se reintenta (descarga de red) y vuelve a fallar.
    (tmp_path / "docs" / "uno.md").write_text("# Uno\n\n" + "gamma " * 120 + "\n", encoding="utf-8")
    request_data(tmp_path, [down, {"package": "demo", "ecosystem": "project", "version": "v2", "files": files}])
    calls = len(http.requested_keys)
    r = index_project(tmp_path, http=http, store=store, embedder=emb)
    assert len(http.requested_keys) > calls and r["no_docs"][0]["package"] == "npm:down"
    assert r["reindexed"] == ["project:demo"]

    # Con --project-only nada de red: la dependencia intacta en el inventario y en Qdrant.
    (tmp_path / "docs" / "uno.md").write_text("# Uno\n\n" + "delta " * 120 + "\n", encoding="utf-8")
    request_data(tmp_path, [down, {"package": "demo", "ecosystem": "project", "version": "v3", "files": files}])
    calls, deletes = len(http.requested_keys), len(store.deleted)
    r = index_project(tmp_path, http=http, store=store, embedder=emb, project_only=True)
    assert r["reindexed"] == ["project:demo"] and r["indexed"] == r["deleted"] == []
    assert len(http.requested_keys) == calls, "con --project-only no se reintenta la dependencia caída"
    assert len(store.deleted) == deletes, "con --project-only no se borra ninguna otra entrada"
    entry = inventory(tmp_path)["packages"]["npm:down"]
    assert entry["status"] == "no_docs" and entry["reason"].startswith("Error al descargar")
    assert store.count_chunks("npm", "down") == 0


def test_a_project_without_readable_files_is_no_docs(tmp_path):
    request_data(tmp_path, [{"package": "demo", "ecosystem": "project", "version": "v1", "files": ["docs/falta.md"]}])
    r = index_project(tmp_path, http=FakeHttp({}), store=FakeStore(), embedder=FakeEmbedder())
    assert r["indexed"] == [] and r["no_docs"][0]["package"] == "project:demo"
    assert inventory(tmp_path)["packages"]["project:demo"]["status"] == "no_docs"


def test_drop_uses_the_inventory_collection(tmp_path):
    (tmp_path / ".docs-rag").mkdir()
    (tmp_path / ".docs-rag" / "inventory.json").write_text('{"collection": "docs_abc"}', encoding="utf-8")
    store = FakeStore()
    store.ensure(3)
    assert drop(tmp_path, store=store) == {"collection": "docs_abc", "deleted": True}


def test_read_token_from_the_project_env(tmp_path, monkeypatch):
    monkeypatch.delenv("GITHUB_TOKEN", raising=False)
    assert read_token(tmp_path) is None
    (tmp_path / ".env").write_text("OTRO=1\nexport GITHUB_TOKEN=\"ghp_x\"  # comentario\n", encoding="utf-8")
    assert read_token(tmp_path) == "ghp_x"
    (tmp_path / ".env").write_text("GITHUB_TOKEN=ghp_y # nota\n", encoding="utf-8")
    assert read_token(tmp_path) == "ghp_y"


SPANISH_KEYS = {"paquete", "paquetes", "ecosistema", "origen", "fuente", "tipo_doc", "ruta_titulos", "texto", "tiene_codigo", "simbolos", "coleccion", "estado", "indexado", "indexados", "sin_doc", "motivo", "filtros", "huella", "fragmentos", "truncados", "avisos"}


def _keys(field_value):
    if isinstance(field_value, dict):
        for k, v in field_value.items():
            yield k
            yield from _keys(v)
    elif isinstance(field_value, list):
        for v in field_value:
            yield from _keys(v)


def test_inventory_summary_and_payload_in_english(tmp_path):
    store = FakeStore()
    request_data(tmp_path, [{"package": "zustand", "ecosystem": "npm", "version": "5.0.2"}, {"package": "left-pad", "ecosystem": "npm", "version": "1.3.0"}])
    summary = index_project(tmp_path, http=FakeHttp(NPM), store=store, embedder=FakeEmbedder())
    inv = inventory(tmp_path)
    payloads = [p["payload"] for p in store.points.values()]
    used = set(_keys(summary)) | set(_keys(inv)) | set(_keys(payloads))
    assert not used & SPANISH_KEYS
    assert inv["packages"]["npm:zustand"]["status"] == "indexed"
    assert inv["packages"]["npm:left-pad"]["status"] == "no_docs"
    assert {"package", "ecosystem", "doc_type", "source", "heading_path", "text", "has_code"} <= set(payloads[0])


def test_migrates_the_legacy_index(tmp_path):
    folder = tmp_path / ".docs-rag"
    folder.mkdir()
    (folder / "inventario.json").write_text('{"coleccion": "docs_viejo", "paquetes": {}}', encoding="utf-8")
    (folder / "peticion.json").write_text('{"paquetes": []}', encoding="utf-8")
    request_data(tmp_path, [{"package": "zustand", "ecosystem": "npm", "version": "5.0.2"}])
    opened = []

    def open_store(name):
        opened.append(name)
        stale = FakeStore()
        stale.ensure(3)
        return stale

    r = index_project(tmp_path, http=FakeHttp(NPM), store=FakeStore(), embedder=FakeEmbedder(), open_store=open_store)
    assert opened == ["docs_viejo"]
    assert not (folder / "inventario.json").exists() and not (folder / "peticion.json").exists()
    assert r["indexed"] == ["npm:zustand"] and r["collection"].startswith("docs_v2_")
    assert any("docs_viejo" in a for a in r["warnings"])


def _project_payloads(root, files):
    store = FakeStore()
    request_data(root, [{"package": "demo", "ecosystem": "project", "version": "v1", "files": files}])
    index_project(root, http=FakeHttp({}), store=store, embedder=FakeEmbedder())
    return [p["payload"] for p in store.points.values()]


def _assert_lines_point_at_the_file(root, payloads, source):
    file_lines = (root / source).read_text(encoding="utf-8").splitlines()
    mine = [p for p in payloads if p["source"] == source]
    assert len(mine) > 1
    for payload in mine:
        first, last = payload["lines"]
        assert "\n".join(file_lines[first - 1 : last]).strip() == payload["text"].strip()


def test_lines_of_a_markdown_file_count_on_the_file(tmp_path):
    body = "\n\n\n".join(f"## Sección {i}\n\n" + f"palabra{i} " * 60 for i in range(4))
    (tmp_path / "guia.md").write_text("\n# Guía\n\n\n\n" + body + "\n", encoding="utf-8")
    payloads = _project_payloads(tmp_path, ["guia.md"])
    _assert_lines_point_at_the_file(tmp_path, payloads, "guia.md")


def test_lines_of_an_mdx_file_with_frontmatter_count_on_the_file(tmp_path):
    body = "\n\n".join(f"## Sección {i}\n\n" + f"palabra{i} " * 60 for i in range(4))
    (tmp_path / "pagina.mdx").write_text("---\ntitle: Página\n---\n\nimport X from './x'\n\n# Página\n\n" + body + "\n", encoding="utf-8")
    payloads = _project_payloads(tmp_path, ["pagina.mdx"])
    _assert_lines_point_at_the_file(tmp_path, payloads, "pagina.mdx")


def test_lines_of_a_crlf_markdown_file_count_on_the_file(tmp_path):
    body = "\n\n".join(f"## Sección {i}\n\n" + f"palabra{i} " * 60 for i in range(4))
    (tmp_path / "win.md").write_bytes(("\n# Guía\n\n" + body + "\n").replace("\n", "\r\n").encode("utf-8"))
    payloads = _project_payloads(tmp_path, ["win.md"])
    _assert_lines_point_at_the_file(tmp_path, payloads, "win.md")


def test_an_rst_project_file_has_no_lines(tmp_path):
    (tmp_path / "guia.rst").write_text("Guía\n====\n\n" + "texto " * 40 + "\n", encoding="utf-8")
    payloads = _project_payloads(tmp_path, ["guia.rst"])
    assert payloads and all(p["lines"] is None for p in payloads)
