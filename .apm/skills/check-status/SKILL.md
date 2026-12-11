---
name: check-status
description: "Resume rama, modo, token del forge, requisitos y cambios sin commit antes de elegir el momento. Úsala al empezar una tarea o cuando el flujo necesite comprobar el estado."
---

### Herramienta: CHECK_STATUS

- **Descripción**: Úsala cuando necesites saber la rama actual, la rama base, el modo de trabajo, si hay cambios sin commit, si la rama sigue a un remoto, si el `.env` del proyecto tiene el token del forge, de qué cuenta es, si está Node 24+, si OpenCode es 2.4.3 o superior cuando hay CLI, y si los agentes tienen modelo.

- **Comando de Terminal**: `bash "<carpeta de esta skill>/scripts/check-status.sh"`

Se lanza desde la raíz del repositorio git. La carpeta de esta skill es la que contiene este `SKILL.md`. Rutas por herramienta: `delivery-workflow/references/tool-paths.md`.

#### Especificación de Argumentos

No recibe argumentos.

#### Reglas de Invocación Críticas

- **Procesamiento de respuestas**: El script escribe, en este orden, el repositorio, la rama, la rama base, el modo (`Mode:`, y en simple mode `Rama por defecto:`), el token de GitHub y GitHub CLI (en GitLab, `Forge:` con el host, el token de GitLab y la cuenta), Node, OpenCode solo si la herramienta activa es opencode y el comando está en el PATH (`OpenCode:`: la versión, o que hace falta 2.4.3 o superior), los modelos de los agentes de la herramienta activa (`Modelos:`: sin configurar, configurado o desincronizado; si no se detecta la herramienta, dice cómo fijar `GIT_WORKFLOW_TOOL`), el remoto con los commits por subir y por bajar, el último commit, la pull request abierta de esta rama si hay token (número, `reviewDecision` e issue de `Closes #N`), los ficheros preparados, los modificados sin preparar y los que no tienen seguimiento. Con código de salida distinto de 0, comunica el error. Toma la rama y los ficheros solo de esta salida. Si la línea de la pull request dice `CHANGES_REQUESTED` y una issue, el momento es cambios pedidos.
- **Modo**: Sale de `.delivery-workflow.yml` en la raíz de `origin/staging` (sin `staging` en `origin`, de la rama base de `origin`), no de la copia local: da igual la rama actual. Lleva una línea `mode: team` o `mode: simple`, con comillas o comentarios si se quiere. Sin fichero, `team`; si solo está en la copia local, la línea lo dice. Solo `Mode: team` y `Mode: simple` son correctas: otra dice qué falta, y el flujo para. En simple mode, `Pull request:` es la abierta de `staging` a la rama por defecto, se esté en la rama que se esté; si dice «no se pudo consultar», no des por hecho que no hay ninguna.
- **Forge**: Sale de `GIT_WORKFLOW_FORGE` (`github` o `gitlab`), del entorno o del `.env`. Sin ella, un `origin` en `gitlab.com` es GitLab y cualquier otro host, GitHub. Una instancia propia de GitLab declara `GIT_WORKFLOW_FORGE=gitlab`, y `GIT_WORKFLOW_FORGE_URL` da la dirección `https://` si la web no está en el host de `origin`. El token es `FORGE_TOKEN`; si no está, valen `GITHUB_TOKEN` y `GITLAB_TOKEN`.
- **Cambios pedidos en GitLab**: `CHANGES_REQUESTED` si un revisor pidió cambios o queda sin resolver un hilo de alguien distinto del autor, hasta que se resuelve. `APPROVED` con alguna aprobación y ninguna pendiente.
- **Forks en GitLab**: No se admiten. Con el aviso de fork, dilo: el flujo no ve ni abre merge requests hacia el proyecto original.
- **Si falla algo en GitLab**: Sin `FORGE_TOKEN`, la persona lo añade al `.env` (en `.gitignore`) con un token propio con permiso `api`. Sin `curl` o Node, pide que los instale. La sesión de `glab` y las variables del entorno con tokens no cuentan.
- **Si una línea `Forge:` trae un error**: Comunícalo antes de seguir.
- **Si la rama base no se detecta**: Pide que se defina `GIT_WORKFLOW_BASE` con su nombre.
- **Si falta el token del forge**: Repite el error del script: falta `FORGE_TOKEN` en el `.env` con un token de su cuenta. En GitHub todo lo que lo toca falla; en GitLab necesita permiso `api`. El `.env` va en `.gitignore`. Los scripts lo leen en cada llamada: no cuentan la sesión de `gh`/`glab` ni las variables del entorno.
- **Si el forge rechaza el token**: En GitHub, `GitHub CLI` lo dice solo ante `Bad credentials`; en GitLab, lo dice `GitLab:`. Pide que cree otro token y lo cambie en el `.env`.
- **Si la red está bloqueada**: En GitHub lo dice `GitHub CLI`; en GitLab, `GitLab:` o `Forge:`. El token no se ha comprobado: no pidas otro. Di que compruebe la red o que el sandbox permita el host del forge (`/setup-sandbox` lo deja en la allowlist; `/expand-sandbox` añade un host).
- **Si no se pudo comprobar la cuenta**: Otro error de `gh api user` sale tal cual en `GitHub CLI:`; en GitLab, el mensaje de `GitLab:` que no sea rechazo ni red. No pidas otro token.
- **Si `Modelos:` dice «sin configurar» o «desincronizado»**: No es un error ni bloquea. Dilo una vez: los agentes usan el modelo del chat, y para elegir uno la persona ejecuta `/configure-models` (tras `apm install` o `apm update` se reponen las líneas de modelo que `apm install` borra). Con «no se pudo comprobar», sigue. Si dice que los agentes de opencode aún llevan `skills:`, di además que ejecute `/configure-models` antes de usar el flujo: un proveedor `openai-compatible` puede rechazar ese campo.
- **Si falta `gh` (en GitHub) o Node 24+**: Fallarán la issue, la pull request, las etiquetas, la spec en la issue y la caché de revisores. Pide que los instale antes de dejar la tarea escrita. `gh` es obligatorio en GitHub.
- **`gh` anterior a 2.82.1 (GitHub)**: Si `gh version` se puede leer y es menor que `2.82.1`, avisa de que hay que actualizar: `gh pr edit` falla en versiones antiguas. La salida y el código de salida no cambian. A `2.82.1` o más, o si no se puede leer, no avisa. En GitLab no hay este aviso.
- **Si `OpenCode:` pide 2.4.3 o superior**: Solo en opencode. No es un error ni bloquea. Dilo una vez: hay que actualizar OpenCode. Sin línea `OpenCode:`, o no trabajas en opencode o el comando no está en el PATH: no lo pidas en otras herramientas.
- **Si `Modelos:` pide `GIT_WORKFLOW_TOOL`**: No bloquea. Dilo una vez: añadir `GIT_WORKFLOW_TOOL=opencode|claude|cursor|codex` al `.env` o al entorno cuando hay varias herramientas instaladas.
