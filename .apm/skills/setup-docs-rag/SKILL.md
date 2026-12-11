---
name: setup-docs-rag
description: "Configura el RAG local de documentación: indexa las versiones fijadas en Qdrant y registra el MCP `docs-rag` en el proyecto. Úsala para que las consultas no salgan del ordenador o para reindexar tras cambiar dependencias."
---

### Herramienta: SETUP_DOCS_RAG

- **Descripción**: Úsala para montar el RAG local de documentación del proyecto, que convive con el `context7` que `apm install` registra en la config del proyecto. Hace cuatro cosas:
  - Lee los manifiestos y lockfiles del proyecto y saca cada dependencia y cada runtime fijado con su versión.
  - Descarga la documentación oficial de esa versión y la trocea con los metadatos de su tipo de documentación.
  - La indexa en un Qdrant local con `nomic-embed-text` (Ollama).
  - Instala el MCP `docs-rag` en `.docs-rag/`, lo registra en la config del proyecto de cada herramienta y escribe la regla de precedencia en `AGENTS.md` o `CLAUDE.md`.

  La receta está en `docs/research/rag-documentacion-python-3.15.pdf` del repositorio de delivery-workflow. Funciona en la herramienta donde instalaste el paquete con APM.
- **Comando de Terminal**: `node "<carpeta de esta skill>/scripts/setup-docs-rag.mjs" ORDEN [OPCIONES]`, desde la raíz del repositorio.

La carpeta de esta skill es la que contiene este `SKILL.md`. Rutas por herramienta: `delivery-workflow/references/tool-paths.md`.

#### Todo vive en el proyecto

- El código del MCP, su entorno Python y el índice van en `.docs-rag/` (`app/`, `venv/`, `inventory.json`, `request.json` y `docs/`). La carpeta trae su propio `.gitignore` con `*`.
- El registro va en la config del proyecto: `opencode.json` (opencode), `.mcp.json` (Claude Code), `.cursor/mcp.json` (Cursor) y `.codex/config.toml` (Codex). La entrada usa rutas relativas al proyecto, sin rutas de este ordenador. La de opencode arranca con `bash` y va antes a la raíz del repositorio git, porque opencode lanza el servidor en la carpeta desde la que se abre. La skill no toca el `.gitignore` del proyecto: cada proyecto decide si sube esos ficheros.
- `docs-rag` es un extra opcional que convive con `context7`, registrado por `apm install` en la config del proyecto. Esta skill no toca `context7` ni ninguna config de usuario: sin `docs-rag`, la documentación queda en `context7` sin ningún paso extra.
- `apply` escribe la regla de precedencia en `AGENTS.md` o `CLAUDE.md`, en su propio bloque delimitado (`<!-- delivery-workflow:docs-precedencia -->` … `<!-- /delivery-workflow:docs-precedencia -->`): lo indexado se consulta en `docs-rag` y `context7` respalda el resto, con la cláusula de que quien consulte `context7` diga qué paquete y por qué. El bloque de librerías «Context7» (`<!-- delivery-workflow:context7 -->`) es de otra skill y nunca se toca. `reset` retira el bloque de precedencia.
- Un `opencode.jsonc` que declare `docs-rag` no se modifica: `apply` lo avisa en las `notes`.
- `apm install` no lee ni cambia nada de esto.

#### Especificación de Argumentos

1. **Orden** _(Obligatorio)_:
   - `detect`: no escribe nada. Devuelve:
     - `inventory`:
       - `dependencies`, cada una con `package`, `ecosystem`, `version`, `origin` y `source`. `origin` vale `lockfile`, `pinned` o `range` (mínima del rango, con aviso).
       - `runtimes`: Python, Node, Go y Rust fijados en `.python-version`, `requires-python`, `.nvmrc`, `.node-version`, `engines.node`, `go.mod` o `rust-toolchain.toml`.
       - `discarded`, cada una con su `reason`.
       - `manifests` y `warnings`.
     - `requirements`: `docker`, `ollama`, `uv`, `model` y `qdrant`, cada uno con `ok` y `detail`.
     - `index`: si ya hay índice (`exists`), cuántos paquetes están `indexed`, cuáles quedaron en `no_docs` y por qué, y los `chunks`. `legacy: true` si solo hay un índice del formato anterior.
     - `tools`: el fichero de config del proyecto y si `docs-rag` está registrado en cada herramienta (`registered`).
   - `apply`: hace todo el proceso:
     1. Comprueba los requisitos. Si falta alguno, para sin tocar nada.
     2. Escribe `.docs-rag/request.json`.
     3. Usa el Qdrant que ya responda en `localhost:6333` (`qdrant: "existing"`). Si no hay ninguno, arranca el contenedor `docs-rag-qdrant`. Después descarga `nomic-embed-text` si no está (`model`: `unchanged` o `downloaded`).
     4. Instala el código en `.docs-rag/app` y su entorno en `.docs-rag/venv`.
     5. Indexa solo lo que cambió: lo nuevo, las versiones distintas y lo que ya no está. Un índice del formato anterior (`.docs-rag/inventario.json`) se borra y se indexa todo de nuevo.
     6. Registra `docs-rag` en la config del proyecto de cada herramienta (sin tocar los demás servidores ni ninguna config de usuario) y escribe el bloque de precedencia en `AGENTS.md` o `CLAUDE.md`. Si el bloque ya estaba, se reemplaza; el bloque de librerías «Context7» se conserva.

     Repetirlo sin cambios no descarga ni embebe nada.
   - `reset`: quita el MCP `docs-rag` de la config del proyecto y retira el bloque de precedencia. Sin `docs-rag`, la documentación vuelve a `context7`, ya registrado por `apm install`, sin ningún paso extra. Con `--drop-index` borra también la colección de Qdrant y la carpeta `.docs-rag/` entera.
2. **`--libs a,b,c`** _(Opcional)_: solo esas dependencias. Sin la opción, todas las del inventario con versión. Lo que ya estaba indexado y no se pide se borra del índice.
3. **`--no-runtimes`** _(Opcional)_: no indexa la documentación de los runtimes.
4. **`--target opencode|cursor|claude|codex`** _(Opcional)_: una sola herramienta. Por defecto, todas las que tengan carpeta de agentes.
5. **`--drop-index`** _(Opcional, solo con `reset`)_.

#### Reglas de Invocación Críticas

- **Tú hablas, el script no**: El script nunca pregunta. Las preguntas las haces tú y le pasas las respuestas con `--libs` y `--no-runtimes`.
- **Flujo**:
  1. Lanza `detect`.
     - Si falla porque no hay carpeta de agentes, dile a la persona que ejecute `apm install`.
     - Si alguno de `requirements.docker`, `requirements.ollama` o `requirements.uv` tiene `ok` en `false`, enseña su `detail` y para hasta que lo instale.
  2. Muestra el inventario:
     - Una tabla con paquete, ecosistema, versión y origen: primero los runtimes, después las dependencias.
     - Debajo, en una línea, las `discarded` con su `reason` y los `warnings`.
     - Si ya hay índice, di cuántos paquetes tiene, cuáles están en `no_docs` y si `docs-rag` está registrado en la config del proyecto de cada herramienta. Si `index.legacy` es `true`, avisa de que se indexará todo de nuevo.
  3. Pregunta **una vez**: «¿Indexo esto? [Enter = sí | nombre de un paquete para quitarlo | "sin runtimes"]». Repite hasta que acepte.
  4. Avisa de lo que tarda la primera vez: descarga Qdrant, el modelo de embeddings, el reordenador y la documentación, y luego embebe. Después, lanza `apply` con `--libs` solo si la persona quitó algo. El progreso sale por stderr.
  5. Muestra el resultado:
     - Una tabla con herramienta, archivo de configuración y `result`.
     - El resumen del `index`: `indexed`, `reindexed`, `deleted`, `unchanged`, `no_docs` con su `reason`, y `chunks`.
     - Las `notes` y los `warnings`.
  6. Recuerda recargar el editor, o la sesión de opencode, Claude Code o Codex, para que cargue el MCP.
- **Qué sale del ordenador**: solo la descarga de la documentación, desde PyPI, Read the Docs, npm, GitHub, gitlab.com, codeberg.org, api.bitbucket.org, el host del remoto git de un paquete autogestionado (GitLab o Gitea/Forgejo), docs.rs, crates.io, proxy.golang.org, go.dev, nodejs.org o docs.python.org. Las preguntas de los agentes y los fragmentos se quedan en local.
- **`GITHUB_TOKEN`**: si está en el `.env` del proyecto o en la terminal, se usa solo para subir el límite de la API de GitHub (`api.github.com` y `raw.githubusercontent.com`); GitLab, Gitea, Forgejo y Bitbucket no lo reciben. Nunca se escribe en ningún archivo.
- **Cuándo repetirla**: tras cambiar dependencias o el lockfile, vuelve a lanzar `/setup-docs-rag`; solo se reindexa lo que cambió. Con `apm install` o `apm update` no hace falta.
- **Procesamiento de respuestas**: El script escribe JSON por stdout, con las claves en inglés. Los textos para la persona (`notes`, `warnings`, `detail`, `reason`) van en español.
  - `result` vale `changed`, `unchanged` o `missing`.
  - Si el código de salida no es 0, lee el error y comunícalo. Un archivo de configuración con JSON o TOML inválido no se modifica.
  - Usa solo los paquetes, versiones y resultados que devuelve el script.

#### El MCP `docs-rag`

Tiene dos herramientas, con el mismo flujo que Context7:

- `resolve_package(name)`: los paquetes indexados que coinciden (`packages`), cada uno con `package` (`ecosystem:package`), `version`, `status`, `doc_type` y los `filters` que admite. Si un paquete no tiene documentación, devuelve `no_docs` con el motivo.
- `query_docs(package, question, filters?, k=4)`:
  - Busca 20 candidatos del paquete y los reordena con MiniLM-L6.
  - Devuelve en `results` los `k` mejores, cada uno con `source`, `text`, `heading_path`, `rerank_score` y sus metadatos (`has_code`, `deprecated`, `symbols`…).
  - Si los `filters` no dejan ningún candidato con puntuación ≥ 0, repite sin ellos y devuelve `filtered: false`.

Sin índice, el servidor arranca igual y sus herramientas responden un error que pide lanzar `/setup-docs-rag`.
