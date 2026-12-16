---
name: check-status
description: "Resume rama, modo, token del forge, requisitos y cambios sin commit antes de elegir el momento. Úsala al empezar una tarea o cuando el flujo necesite comprobar el estado."
---

### Herramienta: CHECK_STATUS

- **Descripción**: Úsala para saber la rama y su base, el modo, los cambios sin commit, el remoto, el token del forge y su cuenta, si `CONTEXT7_API_KEY` tiene valor, si la config de usuario de la herramienta activa conserva el Context7 remoto, si están Node 24+, OpenCode 2.4.3+ con CLI, los modelos, los hooks de git, y, con `--gates`, si la constitución está hecha y si la documentación de dependencias está al día.

- **Comando de Terminal**: `bash "<carpeta de esta skill>/scripts/check-status.sh" [--gates]`

Desde la raíz del repo git; la carpeta de esta skill es la de este `SKILL.md` (rutas: `delivery-workflow/references/tool-paths.md`).

#### Especificación de Argumentos

- `--gates` (opcional): añade `Constitución:`, `Documentación:` y `RAG del proyecto:`. Sin él no salen. Otro argumento sale con código 2 y error en stderr.

#### Reglas de Invocación Críticas

- **Procesamiento de respuestas**: Escribe, en orden: repositorio, rama, rama base, modo (`Mode:`, y en simple mode `Rama por defecto:`), token de GitHub y GitHub CLI (en GitLab, `Forge:` con host, token y cuenta), `Context7:` solo si `CONTEXT7_API_KEY` tiene valor en `.env`, Node, OpenCode en opencode con CLI en el PATH (`OpenCode:`: versión o que falta 2.4.3+), `Hooks de git:` (`instalados`, `faltan`, `desactualizados`, `otro gestor` o `no se pudo comprobar`), `Reglas:` (hook de reglas de la herramienta activa: `activas`, `faltan` o `no se pudo comprobar`), solo con `--gates`, `Constitución:` (`hecha` o `ausente` con motivo; exige `docs/CONSTITUTION.md` y `AGENTS.md` con contenido fuera del bloque Context7; sin `CLAUDE.md`) y `Documentación:` (`al día` o `desfasada`; compara las dependencias directas con el bloque Context7 de `AGENTS.md`/`CLAUDE.md` y, con `docs-rag` registrado, con `.docs-rag/inventory.json`; nombra faltantes y desfasadas por fuente), los modelos de los agentes de la herramienta activa (`Modelos:`: sin configurar, configurado o desincronizado; si `GIT_WORKFLOW_TOOL` no es válido, dice cómo corregirlo), `Context7 remoto:` solo si la config de usuario de la herramienta activa declara el servidor remoto, el remoto con los commits por subir y por bajar, el último commit, la pull request de esta rama si hay token (número, `reviewDecision` e issue de `Closes #N`), los ficheros preparados, los modificados sin preparar y los sin seguimiento. Si sale distinto de 0, comunica el error. Rama y ficheros, solo de esta salida. Si la pull request dice `CHANGES_REQUESTED` y una issue, el momento es cambios pedidos.
- **Modo**: Sale de `.delivery-workflow.yml` en `origin/staging` (sin `staging`, de la rama base), no de la copia local. Lleva `mode: team` o `mode: simple`, con comillas o comentarios; sin fichero, `team`; solo en la copia local, la línea lo dice. Otra cosa: dice qué falta y para. En simple mode, `Pull request:` es la de `staging` a la rama por defecto; «no se pudo consultar» no significa que no haya.
- **Forge**: Sale de `GIT_WORKFLOW_FORGE` (`github` o `gitlab`), del entorno o del `.env`; sin ella, `gitlab.com` es GitLab y otro host, GitHub. Una instancia propia declara `GIT_WORKFLOW_FORGE=gitlab`; `GIT_WORKFLOW_FORGE_URL` da el `https://` si la web no está en ese host. El token es `FORGE_TOKEN`, o `GITHUB_TOKEN` y `GITLAB_TOKEN`.
- **Cambios pedidos en GitLab**: `CHANGES_REQUESTED` si un revisor pidió cambios o queda sin resolver un hilo ajeno, hasta que se resuelve. `APPROVED` con alguna aprobación y ninguna pendiente.
- **Forks en GitLab**: No se admiten: con el aviso de fork, dilo.
- **Si falla algo en GitLab**: Sin `curl` o Node, pide que los instale; el token, como en «Si falta el token del forge».
- **Si una línea `Forge:` trae un error**: Comunícalo antes de seguir.
- **Si la rama base no se detecta**: Pide que se defina `GIT_WORKFLOW_BASE` con su nombre.
- **Si falta el token del forge**: Repite el error del script: falta `FORGE_TOKEN` en `.env` (en `.gitignore`) con un token de su cuenta; en GitLab, con permiso `api`. Los scripts lo leen en cada llamada; no valen la sesión de `gh`/`glab` ni el entorno.
- **Si `Reglas:` no dice «activas»**: Repite su motivo y su orden.
- **Si `Constitución:` dice `ausente`**: Para; la primera tarea tras `apm install` es `/setup-constitution`.
- **Si `Documentación:` dice `desfasada`**: Context7 y RAG se resuelven por separado; RAG solo cuenta con `docs-rag` registrado.
- **Si el forge rechaza el token**: En GitHub, `GitHub CLI` lo dice solo ante `Bad credentials`; en GitLab, lo dice `GitLab:`. Pide otro token en el `.env`.
- **Si la red está bloqueada**: En GitHub lo dice `GitHub CLI`; en GitLab, `GitLab:` o `Forge:`. El token no se ha comprobado: no pidas otro. Di que compruebe la red o que el sandbox permita el host (`/setup-sandbox`, `/expand-sandbox`).
- **Si no se pudo comprobar la cuenta**: Sale tal cual en `GitHub CLI:` o `GitLab:`. No pidas otro token.
- **Si `Modelos:` dice «sin configurar» o «desincronizado»**: No bloquea. Dilo una vez: los agentes usan el modelo del chat; para elegir uno, `/configure-models` (`apm install` borra esas líneas). Con «no se pudo comprobar», sigue. Si los agentes de opencode aún llevan `skills:`, pide `/configure-models` antes de usar el flujo: un proveedor `openai-compatible` puede rechazar ese campo.
- **Si falta `gh` (en GitHub) o Node 24+**: Fallarán la issue, la pull request, las etiquetas, la spec y la caché de revisores. Pide que los instale antes de escribir la tarea.
- **`gh` anterior a 2.82.1 (GitHub)**: Si `gh version` es menor que `2.82.1`, avisa de que hay que actualizar: `gh pr edit` falla en versiones antiguas. No cambia la salida; sin versión legible o en GitLab, no avisa.
- **Si `OpenCode:` pide 2.4.3 o superior**: Solo en opencode. No bloquea. Dilo una vez: hay que actualizar OpenCode. Sin línea `OpenCode:` (otra herramienta o sin el comando en el PATH), no lo pidas.
- **Si `Modelos:` dice que `GIT_WORKFLOW_TOOL` no es válido**: No bloquea. Dilo una vez: corregir `GIT_WORKFLOW_TOOL` en el `.env` o en el entorno con `opencode|claude|cursor|codex`.
- **Si `Hooks de git:` dice `faltan` o `desactualizados`**: Lanza `install-git-hooks.sh` de `commit-changes` una vez. `otro gestor` (`core.hooksPath` o un hook propio) no bloquea: el script escribe la línea que lo encadena.
- **Si sale `Context7:`**: `CONTEXT7_API_KEY` tiene valor en `.env`. Dilo una vez y recuerda cargarlo antes de abrir el editor; nunca muestres el valor. Vacía o ausente, no hay línea.
- **Si sale `Context7 remoto:`**: La config de usuario de la herramienta activa aún declara `https://mcp.context7.com/mcp`; el proyecto usa el local que instala `apm`. No borres ni edites esa config (rutas en `delivery-workflow/references/tool-paths.md`): quien quiera quitarla, a mano. Sin remoto, no hay línea.
