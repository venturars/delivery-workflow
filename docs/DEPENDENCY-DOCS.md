# Documentación de las dependencias

Context7 da a los agentes la documentación de la versión que usa tu proyecto; el RAG local es un extra opcional para que las consultas no salgan de tu ordenador. Cada uno tiene su doc: [Context7](CONTEXT7.md) y [RAG local](RAG-LOCAL.md).

`code-developer` y `code-tester` consultan la documentación oficial antes de usar una API de una dependencia. `/setup-docs-rag` lee las dependencias de `package.json`, `requirements.txt`, `pyproject.toml`, `go.mod` y `Cargo.toml`, en la raíz y en las subcarpetas. En un repositorio git las busca con `git ls-files` (sin `node_modules` ni `dist`), que respeta `.gitignore` y no limita la profundidad; sin git recorre hasta 3 niveles. Propone todas salvo los tipos y las utilidades de build, y pide confirmación una sola vez.

## Fuentes de documentación

| Fuente | MCP | Papel | Qué sale del ordenador | Requisitos |
|---|---|---|---|---|
| **Context7** | `context7` | Base: viene con el paquete | El nombre de la librería y la pregunta, hacia Upstash | Ninguno |
| **RAG local** | `docs-rag` | Extra opcional | Solo la descarga de la documentación | Docker, Ollama y `uv` |

`apm install` registra `context7` en la config del proyecto de la herramienta activa, junto al resto de los MCP del paquete, y `apm update` lo mantiene; no hay ningún paso manual ni ninguna config de usuario que tocar. El RAG local se añade con `/setup-docs-rag`, que registra `docs-rag` en la config del proyecto sin tocar `context7`; `reset` lo retira y la documentación vuelve a Context7 sin ningún paso extra.

Con los dos registrados, toda dependencia indexada se consulta en `docs-rag` y `context7` respalda lo que el índice no cubra; quien consulte `context7` con `docs-rag` activo dice en su respuesta qué paquete y por qué ([RAG local](RAG-LOCAL.md)).

Antes de cerrar, `code-developer` compara las dependencias directas del manifiesto con la documentación disponible, sin llamar a ningún script, sin escribir archivos y sin reindexar. Con `docs-rag` registrado, nombra las que faltan en `.docs-rag/inventory.json` recomendando `/setup-docs-rag`. Si `AGENTS.md` o `CLAUDE.md` trae el bloque de librerías «Context7», el mismo aviso nombra las dependencias del manifiesto que no están en el bloque, con la receta dentro del propio aviso: añadirlas a mano al bloque delimitado o pedírselo al agente de la sesión en una frase. Sin bloque y sin `docs-rag` registrado: silencio. La actualización la inicia siempre la persona.

Antes de la primera ronda de código, `check-status --gates` compara las dependencias directas con dos fuentes: el bloque «Context7» de `AGENTS.md` y `CLAUDE.md`, siempre, y `.docs-rag/inventory.json` solo si `docs-rag` está registrado para la herramienta activa. Si faltan dependencias en el bloque, el orquestador pregunta una vez si las añade y solo lo modifica tras la confirmación; si la persona rechaza o queda una fuente desfasada, el código no empieza. Para un inventario RAG desfasado, ofrece `setup-docs-rag`, que conserva su propia confirmación. Las tareas solo de documentación no pasan por esta comprobación de frescura.
