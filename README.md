# delivery-workflow

Paquete [APM](https://github.com/microsoft/apm) para agentes de IA. Lleva una tarea desde la idea hasta la revisión en el forge de tu proyecto, sin salir del chat del agente.

## Qué hace

1. **Piensa la tarea contigo** con preguntas, cada una con su respuesta recomendada.
2. **La deja escrita en el forge:** issue con etiqueta, rama, commit `chore: open #N` y pull request en draft.
3. **Escribe la spec, el plan y las tasks** en la propia issue.
4. **La implementa en hasta nueve rondas** de código y tests, y comprueba la documentación al cerrar el bloque. Cada ronda y cada cierre dejan un comentario en la issue. Un cambio de hasta tres ficheros nombrados en la issue, si no cambia el contrato o el comportamiento de algo que otros usan, va por el ciclo lite: una ronda y un test, o una revisión de `concept-tester` si solo cambia documentación que ningún test lee.
5. **La cierra** con el commit final, el push y la petición de revisión.
6. **Si la revisión pide cambios**, escribe spec, plan y tasks en un comentario de la misma issue y repite el ciclo. Un cambio pedido de hasta tres ficheros va por el ciclo lite.

Se para cuando falta un dato necesario para la spec o para identificar a los revisores, si aparece un secreto o si falla la novena ronda o su cierre.

**Una sesión, una issue.** Cada issue va en su propio chat: al terminar, el orquestador te pide abrir otro para la siguiente. Para retomar una issue en un chat nuevo, di «continúa #N». Para trabajar varias issues a la vez, el lote crea las issues de un plan y prepara cada una en su worktree, con su propio chat.

Además, `/review-pr` revisa una pull request contigo cuando lo pides: [cómo funciona](docs/REVIEW-PR.md).

## Requisitos

- Un proyecto con git y un remoto `origin` en un forge compatible, GitHub o [GitLab](docs/GITLAB.md), en el que puedas escribir.
- APM y Node 24 o superior. En GitHub, además, [GitHub CLI](https://cli.github.com) (`gh`), que no necesita sesión.
- Uno de estos agentes: opencode 2.4.3 o superior, Claude Code, Cursor o Codex.
- Un `.env` en la raíz del proyecto con el token de tu forge ([GitHub](#el-token-de-github) o [GitLab](docs/GITLAB.md#token-y-forge)). Sin eso, el flujo no arranca.

## Instalación

### Preparar el equipo

Una sola vez. Elige tu sistema.

**macOS y Linux:**

```bash
brew install gh node apm          # sin Homebrew: curl -sSL https://aka.ms/apm-unix | sh
```

**Windows:** los scripts del paquete son de `bash`, así que hace falta un entorno de tipo Unix.

- **WSL (recomendada, vale para todos los agentes).** En PowerShell como administrador, `wsl --install`, y reinicia. Abre **Ubuntu**, clona el proyecto dentro de WSL (por ejemplo, en `~/proyectos`) e instala las herramientas. Después sigue desde [Instalar el paquete](#instalar-el-paquete) y abre tu agente desde la terminal de Ubuntu (por ejemplo, con `opencode`; con `cursor .`, Cursor abre el proyecto conectado a WSL). El `.env` va en la raíz del proyecto, dentro de WSL.

  ```bash
  sudo apt update && sudo apt install -y gh
  curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
  source ~/.bashrc && nvm install 24      # el Node de apt puede ser demasiado antiguo
  curl -sSL https://aka.ms/apm-unix | sh
  ```

- **Git Bash (para agentes que lanzan sus comandos con él).** Instala [Git for Windows](https://git-scm.com/download/win), que trae Git Bash. Instala en PowerShell las herramientas. Después abre **Git Bash** y sigue desde [Instalar el paquete](#instalar-el-paquete).

  ```powershell
  winget install --id GitHub.cli
  winget install --id OpenJS.NodeJS.LTS     # comprueba con `node -v` que es 24 o superior
  winget install --id Microsoft.APM --exact --source winget
  ```

### Instalar el paquete

Desde la raíz del proyecto en el que vas a usar el flujo. Para cambiar delivery-workflow, sigue [Trabajar en este repositorio](CONTRIBUTING.md#trabajar-en-este-repositorio). En `--target` pon tu agente: `opencode`, `claude`, `cursor`, `codex` o varios separados por comas.

```bash
apm install venturars/delivery-workflow --target opencode
```

Sin etiqueta, APM instala la rama `staging`, que puede llevar cambios sin publicar. Para una versión publicada, añade `#` y la etiqueta de la [última release](https://github.com/venturars/delivery-workflow/releases/latest) al nombre del paquete.

**Con opencode**, ejecuta `/configure-models` antes de usar el flujo: quita el campo `skills:` de los agentes, que un proveedor `openai-compatible` puede rechazar. Para no repetirlo tras cada `apm install` o `apm update`, usa `/setup-auto-configure-models` y después `apm lifecycle trust` (ver [Modelos de los agentes](#recomendado)).

### El fichero `.env`

El token de tu forge va en el fichero `.env`, en la raíz del proyecto. Añádelo a `.gitignore` (`echo .env >> .gitignore`): sin eso, el flujo no usa el token. El `.env` se queda en tu equipo: no lo subas al repositorio. El push sigue usando tus credenciales de git. [`.env.example`](.env.example) trae todas las variables que el paquete lee de ese fichero.

### El token de GitHub

Los agentes usan el token del `.env` para todo lo que hacen en GitHub (issues, pull requests, etiquetas, revisiones). La sesión de `gh` y las variables de tu terminal no entran en el flujo, así que no hace falta abrir tu herramienta desde la terminal: basta con que encuentre `gh` y `node`, y `/check-status` lo comprueba.

1. Crea un token **clásico** con los permisos `repo` y `read:org` en <https://github.com/settings/tokens/new?scopes=repo,read:org>. Sin `read:org`, GitHub CLI no deja editar una pull request, y eso incluye enlazarla con su issue, ni leer sus revisores. Que sea de tu cuenta: todo lo que haga el flujo aparecerá a tu nombre. Los tokens *fine-grained* no sirven en repositorios personales de otra persona.
2. Añade al `.env` esta línea, con tu token:

   ```
   FORGE_TOKEN=ghp_tu_token
   ```

   Un `.env` con `GITHUB_TOKEN` sigue valiendo si no tiene `FORGE_TOKEN`.

### GitLab

Para usar el flujo con GitLab, sigue [docs/GITLAB.md](docs/GITLAB.md): requisitos, token y diferencias con GitHub.

## Simple mode

Para un proyecto de una sola persona: trabajas en `staging`, una tarea cada vez, sin ramas de tarea, draft ni revisores.

### Configurar antes de empezar

Con el paquete [instalado](#instalación), lanza `/setup-simple-mode`. Deja en `staging` el fichero `.delivery-workflow.yml` con la línea `mode: simple` y lo sube a `origin`; si falta `staging`, pregunta si la crea desde la rama por defecto. El flujo lee el fichero de `origin/staging`, así que da igual la rama en la que estés. `/check-status` tiene que decir `Mode: simple`; si añade un motivo, corrígelo antes de pedir una tarea.

En los ajustes del repositorio, impide que se borre `staging` (en GitHub, una regla de rama con «Restrict deletions»; en GitLab, una rama protegida) y deja solo el merge commit. Al fusionar, GitHub ofrece borrar la rama, y el ajuste «Automatically delete head branches» la borra solo. No exijas pull request para subir a `staging`: el flujo sube ahí sus commits.

### Cómo funciona

- **Una tarea cada vez:** con la pull request de `staging` a `main` abierta, el flujo no empieza otra.
- **Pull request:** sin draft ni revisores. Fusiónala cuando el flujo diga que está lista.
- **Cambios:** escribe «La PR pide cambios» y descríbelos en el mismo mensaje, en comentarios de la pull request o en los dos. El flujo corrige en la misma pull request. Resuelve los hilos atendidos.
- **Fusión:** con merge commit, para que `staging` y `main` no diverjan. La issue se cierra.

Sin el fichero, el proyecto está en team mode: para volver a él, pide a `/setup-simple-mode` que lo quite. Un cambio posterior a la fusión va en una issue nueva.

## Uso

Con el paquete instalado, el flujo funciona por defecto en team mode una vez completada la [Instalación](#instalación): el `.env` y, en opencode, `/configure-models`. Si trabajas solo, configura antes el [simple mode](#simple-mode).

Llama al orquestador con `/delivery-workflow` (en Codex, `$delivery-workflow`) y pide lo que quieras con tus palabras. En opencode, cada skill del paquete es también un comando: escribe `/` y elige la que quieras, por ejemplo `/check-status`. Claude Code y Cursor ya listan las skills con `/`. En Codex, llámalas con `$` en vez de `/`.

| Pide | Qué pasa |
|---|---|
| «Ayúdame a pensar cómo contar usuarios por género» | Una entrevista y un resumen. |
| «Crea la issue y hazla: …» | Todo el flujo, de la issue al commit final. |
| «Crea las issues de este plan: `docs/plan.md`» | Las issues del plan y, para cada una que no espera a otra, un worktree con su rama y su pull request en draft. Solo en team mode. |
| «continúa #42» (en un chat nuevo) | Retoma la issue desde su estado: tasks marcadas y último comentario de ronda o de cierre. |
| «Crea la issue, solo git: …» | Hasta la pull request en draft. El código lo escribes tú. |
| «Guarda `src/users.js` con feat: count users by gender» | Commit de esos ficheros y push. |
| «Que la revisen Ana y Luis» | Pide la revisión y saca la pull request de draft. |
| «La PR pide cambios» | Spec, plan y tasks en un comentario de la misma issue, y se repite el ciclo. |

**Tipos de tarea:** `feat`, `fix`, `docs`, `refactor`, `test`, `chore` y `knowledge`. Las ramas se llaman `número-tipo-descripcion`.

**Rama base:** `GIT_WORKFLOW_BASE` si está definida, si no `staging` si existe, y si no la rama por defecto.

**Cierre de la issue:** la pull request lleva `Closes #N`, y la issue se cierra cuando se fusiona en la rama por defecto del repositorio. Si la rama base es otra, como `staging` con `main` por defecto, fusionar en ella deja la issue abierta. La cierra una pull request hacia la rama por defecto que lleve esa línea, o una persona a mano.

La prosa de issues, spec, pull requests y documentación del ciclo sigue la skill `say-it-straight` (español declarativo); los commits siguen en inglés con `commit-changes`.

**Permisos:** la primera vez que el flujo lanza `bash`, `node`, `git` o `gh`, tu agente puede pedirte permiso. Cómo aprobarlos en cada agente está en [docs/PERMISSIONS.md](docs/PERMISSIONS.md).

### Trabajo en equipo

- **Una persona por issue.** Una sola persona lleva cada issue de principio a fin. Dos personas no trabajan juntas en la misma.
- **Identidad personal.** Cada persona usa su propio token en su [`.env`](#el-fichero-env). En el forge, el flujo actúa con esa cuenta, no con una de servicio ni con un bot.
- **Resultados según la herramienta.** La misma tarea puede dar resultados distintos en Claude Code, Cursor, Codex y opencode. Es lo esperado.
- **Documentos del proyecto.** Los aporta el proyecto y los agentes leen los que existan. Para la documentación de **raíz** (README, LICENSE, NOTICE, contribución), usa `/docs-review` fuera del ciclo de una issue. Si falta `docs/ARCHITECTURE.md`, `concept-developer` lo crea desde una plantilla al escribir la spec; lo que no puede deducir queda como hueco y el flujo pregunta.

## Recomendado

Tras instalar, estos pasos mejoran el resultado.

- **Modelos de los agentes:** `/configure-models` elige el modelo de cada agente según tu suscripción, en cualquiera de las herramientas, para no usar uno que no te conviene. La sesión del orquestador (el chat donde llamas a `/delivery-workflow`) necesita un modelo rápido, porque no escribe código y cada paso relee el chat. `/configure-models` te lo propone junto a los agentes y tú decides: en Claude Code lo escribe si lo aceptas; en las demás herramientas, lo eliges en el chat. `apm install` y `apm update` borran la línea `model` de los agentes: repítelo o activa `/setup-auto-configure-models` y `apm lifecycle trust` para que se restaure solo. Ver [docs/MODELS.md](docs/MODELS.md).
- **Documentación de las dependencias:** para que los agentes lean la documentación de la versión que usas y no escriban código para versiones antiguas. Context7 es la base: `apm install` registra el MCP `context7` en la config del proyecto sin pasos manuales, y envía el nombre de la librería y tu pregunta a un servicio externo, Upstash. El RAG local es el extra recomendado: `/setup-docs-rag` indexa la documentación en tu ordenador y tus consultas no salen de él; convive con Context7, que respalda lo que el índice no cubra, y necesita Docker, Ollama y `uv` (en Windows con opencode, también `bash`: WSL o Git Bash). Ver la [comparación](docs/DEPENDENCY-DOCS.md#fuentes-de-documentación), [docs/CONTEXT7.md](docs/CONTEXT7.md) y [docs/RAG-LOCAL.md](docs/RAG-LOCAL.md).
- **Docker:** la skill `docker-best-practices`, para que el `Dockerfile` y el `docker-compose.yml` fijen versiones y se comprueben antes de la pull request. Ver [docs/DOCKER.md](docs/DOCKER.md).
- **Sandbox preestablecido en la copia:** `/setup-sandbox` activa el sandbox en `.claude/settings.local.json`, `.cursor/sandbox.json`, `.codex/config.toml` y `opencode.json` (reglas de permiso) según las herramientas instaladas, con GitHub o el host GitLab, y los registros de npm, Node.js y PyPI. `/expand-sandbox` fusiona un dominio, un socket Unix en Claude u `origin` HTTPS cuando el sandbox bloquea un comando. Solo cubre las herramientas con local en el proyecto. La skill lanza `apply` tras tu confirmación; si el sandbox de la sesión impide escribir, pide aprobación para ejecutarlo fuera del sandbox, y si tampoco puede, te da el comando para la terminal. Ver [docs/SANDBOX.md](docs/SANDBOX.md).
- **Documentación de raíz:** `/docs-review` comprueba qué hay en la raíz del repositorio (`README.md`, `LICENSE`, `NOTICE`, contribución en `docs/CONTRIBUTING.md` si existe la carpeta `docs/`, `.env.example` opcional, etc.), **crea lo que falte** desde plantillas sin pisar ficheros existentes y propone mejoras sobre lo que ya hay. No genera `AGENTS.md` ni `docs/CONSTITUTION.md` (van con `/setup-constitution`) ni los documentos de compliance (`/setup-compliance`). El README sigue el patrón de [sergiocortessat/job-helper](https://github.com/sergiocortessat/job-helper); la referencia está en `.apm/skills/docs-review/assets/reference.md` tras instalar el paquete. Lánzala en el **proyecto consumidor** tras `apm install`, cuando quieras dejar al día la documentación habitual antes de abrir la primera issue del flujo.
- **Constitución del proyecto:** `/setup-constitution` genera `docs/CONSTITUTION.md`, `AGENTS.md` y, con Claude Code, `CLAUDE.md`, para que los agentes entiendan el proyecto sin leer todo el repositorio; lánzala antes de `/setup-compliance`. Ver [docs/PROJECT-CONSTITUTION.md](docs/PROJECT-CONSTITUTION.md).
- **Compliance:** `/setup-compliance`, para tener la base de los documentos del AI Act y el RGPD del proyecto; es orientativo y no certifica cumplimiento. Ver [docs/COMPLIANCE.md](docs/COMPLIANCE.md).
- **Coste de contexto:** [CONTEXT-COST.md](docs/CONTEXT-COST.md) explica cómo medirlo con `/context` en Claude Code y cómo desactivar, por proyecto, los MCP y plugins que el ciclo no usa.

En opencode 2.x, reinicia opencode después de `apm install` o de `/setup-docs-rag` para que cargue los MCP nuevos.

**Opcional:** `/setup-langfuse --tool <herramienta>` muestra en local las trazas del ciclo, una por sesión del orquestador, y necesita Docker; desde esas trazas, `/report-feedback` abre un borrador de issue de feedback. Ver [docs/LANGFUSE.md](docs/LANGFUSE.md).

Los avisos de PR en Discord solo funcionan en GitHub y están apagados por defecto. `/setup-discord-notifications` los activa y necesita un token con permiso de administración sobre el repositorio. Ver [docs/DISCORD-PR-NOTIFICATIONS.md](docs/DISCORD-PR-NOTIFICATIONS.md).

## Actualizar y desinstalar

- **Actualizar:** `apm update` y haz commit de `apm.yml` y `apm.lock.yaml`. En opencode, repite además el paso de [Instalar el paquete](#instalar-el-paquete).
- **Desinstalar:** `apm uninstall venturars/delivery-workflow`. El `.env` es tuyo: bórralo o déjalo.

## Más información

- [CONTRIBUTING.md](CONTRIBUTING.md): cómo proponer un cambio y cómo trabajar en este repositorio.
- [docs/MAINTENANCE.md](docs/MAINTENANCE.md): cómo se prueba y se publica una versión.
- [CHANGES.md](CHANGES.md): de dónde sale el paquete y qué cambia respecto al original.
- [GLOSSARY.md](GLOSSARY.md): vocabulario del flujo.
- [docs/SANDBOX.md](docs/SANDBOX.md): sandbox preestablecido por herramienta, permisos de opencode y cómo ampliarlo.
- [docs/](docs/): el resto de la documentación.

El paquete tiene licencia Apache 2.0 ([LICENSE](LICENSE), [NOTICE](NOTICE)).
