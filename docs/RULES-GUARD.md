# Hook de reglas

El paquete registra un hook que mira cada llamada antes de que se ejecute: en Claude Code, Cursor y Codex lo registra `apm install`; en opencode lo deja un plugin que se instala una vez con `/setup-rules-guard`. Si la llamada rompe una de las reglas de abajo, el hook la rechaza y el modelo lee qué regla es y qué hacer en su lugar. Si no rompe ninguna, pasa sin cambios. Qué reglas comprueba cada herramienta está en [Por herramienta](#por-herramienta).

Las reglas ya están escritas en las skills y los agentes. Los scripts de las skills las cumplen solos, pero un modelo que escribe el comando a mano, o que olvidó una regla tras una sesión larga, las rompería. El hook cubre ese caso.

## Obligatorio para el ciclo

`/delivery-workflow` no arranca el ciclo sin el hook activo en la herramienta en la que trabajas. Se configura una vez por persona, máquina y herramienta. `/check-status` lo dice en la línea `Reglas:`, con uno de tres estados:

- `activas`: el hook está registrado. En Codex, la línea añade que el proyecto además tiene que ser de confianza: Codex no ejecuta los hooks de un proyecto que no lo es, y `check-status` no puede comprobarlo. En opencode, si la copia de las reglas no está al día, añade que conviene otro `/setup-rules-guard apply`.
- `faltan`: el fichero de hooks no registra el hook de reglas, o en opencode el plugin no está. La línea nombra el fichero y la orden que lo arregla.
- `no se pudo comprobar`: no hay Node, no se conoce la herramienta activa, el fichero de hooks no es JSON válido o, en opencode, falta la skill `setup-rules-guard` o su `detect` falla.

Si la línea no dice `activas`, el orquestador para antes de crear la issue o de lanzar un subagente, y enseña el motivo y la orden. Guardar un trozo, pedir revisión y revisar una pull request siguen permitidos.

| Caso | Orden |
| --- | --- |
| Claude Code, Cursor o Codex sin el hook | `apm install --target <herramienta>` |
| Hook aparcado por la aprobación de ejecutables de APM ([Cómo funciona](#cómo-funciona)) | `apm approve --pending`, después `apm approve` con el nombre que muestra y otro `apm install` |
| opencode sin el plugin | `/setup-rules-guard apply` |

`check-status` solo lee el fichero de hooks de la herramienta activa (`.claude/settings.json`, `.cursor/hooks.json` o `.codex/hooks.json`) o, en opencode, la salida de `detect`: no ejecuta `apm` ni el hook. Mira la carpeta en la que trabajas, que en un worktree es la raíz del worktree.

## Reglas

| # | Regla | Qué rechaza | Qué dice el mensaje |
| --- | --- | --- | --- |
| R1 | Sin force push | `git push` con `-f`, `--force`, `--force-with-lease`, `--force-if-includes` o un refspec con `+` | Usa `launch-push`, que no admite force push. |
| R2 | Sin saltarse los hooks de git | Cualquier orden de git con `--no-verify` o con `-c core.hooksPath=…`, y `git commit -n` | Las comprobaciones no se saltan: arregla lo que fallan. |
| R3 | Solo los ficheros nombrados en un commit | `git add` con `-A`, `--all`, `.`, `./`, `:/`, `:/.`, `:(top)` o `*`, y `git commit` con `-a` o `--all` (también `-am`) | Usa `commit-changes` con los ficheros uno a uno. |
| R4 | El merge lo hace la persona | `gh pr merge`, `glab mr merge`, `gh.sh pr merge`; `gh api`, `gh.sh api` hacia `…/pulls/N/merge` y `glab api` hacia `…/merge_requests/N/merge`; `git push` a la rama por defecto; en `Mode: team`, también `git push` a `staging` | El merge lo hace la persona. Sube tu rama con `launch-push`. |
| R5 | El `.env` no se lee ni se sube | Read, Edit, MultiEdit, Write o Grep (campo `path`) sobre `.env`; `cat`, `head`, `tail`, `less`, `more`, `grep`, `egrep`, `fgrep`, `rg`, `bat`, `source`, `.`, `sed`, `awk`, `cut`, `sort`, `nl`, `tac`, `xxd`, `od`, `strings`, `base64`, `diff`, `cp`, `mv` o `scp` sobre `.env`; `git add` de un `.env` | Los scripts leen el token solos. Nombra el fichero, nunca el valor. |
| R6 | El orquestador no espera con órdenes vacías | En el chat principal, una orden de Bash que solo sea `sleep` o `true` o `:` solos | Cierra el turno y espera el aviso del subagente. |
| R7 | Todo encargo del ciclo empieza con el bloque fijo | Lanzar `concept-developer`, `code-developer`, `code-tester`, `concept-tester` o `legal-advisor` sin el bloque `Issue:` / `Huella:` / `Ronda:` / `Task:` al principio; a los cuatro primeros, también sin la línea `Reporte:` | Dice qué línea falta y remite a «Formato del encargo» de `delivery-workflow`. |
| R8 | `code-developer` no toca la documentación | Edit, MultiEdit o Write de `code-developer` en `docs/`, `README.md`, `AGENTS.md` o `CLAUDE.md` de la raíz | Esa documentación la cambia `concept-developer`: nómbrala al cerrar como desfasada. |

Detalles que fijan el alcance:

- **R4** toma la rama por defecto de `origin/HEAD` (sin él, `origin/main` o `origin/master`) y el modo de `.delivery-workflow.yml` en `origin/staging`, igual que `check-status`. En `Mode: simple` se trabaja y se sube en `staging`, así que ese push pasa. Sin fichero, o con uno no válido, el modo es `team`. Un `git push` sin refspec cuenta como push a la rama actual. `git push --all` y `git push --mirror` suben todas las ramas: cuentan como push a la rama por defecto y, en `Mode: team`, a `staging`. La llamada `api` hacia el endpoint de merge se rechaza con cualquier método, también un `GET`, porque la regla mira la ruta y no el método.
- **R2** lee el valor de `-c` (y de `--config-env`) en cualquier orden de git: `git -C dir -c core.hooksPath=/dev/null commit` se rechaza igual que `--no-verify`. Otros `-c`, como `-c user.name=x`, pasan.
- **R5** bloquea el fichero que se llama exactamente `.env`, en cualquier carpeta. `.env.example`, `.env.sample` y parecidos se leen y se editan.
- **R6** solo mira el chat principal. Un subagente puede esperar con `sleep`. La orden tiene que ser entera `sleep` con cualquier argumento, o `true` o `:` sin argumentos. `echo` siempre pasa: sirve para escribir un aviso, no para esperar. `sleep 5 && gh pr view 1` pasa, y también `sleep 5 && echo listo` y `echo hola > fichero`. En Claude Code reconoce el chat principal porque la entrada del hook no trae `agent_type`. Una sesión lanzada con `claude --agent` lo trae también en el chat principal, así que R6 no la mira. Cómo lo reconoce cada herramienta está en [Por herramienta](#por-herramienta).
- **R7** exige que las cuatro líneas del bloque sean las primeras del encargo, con el patrón de «Formato del encargo». Los demás subagentes (`Explore`, `pr-reviewer`…) no se miran.
- **R8** usa el `agent_type` que Claude Code añade a la entrada del hook cuando la llamada viene de un subagente. En el chat principal, el mismo cambio pasa, salvo en una sesión lanzada con `claude --agent code-developer`: ahí el chat principal trae ese `agent_type` y R8 lo trata como `code-developer`.

## Por herramienta

R6, R7 y R8 necesitan saber si la llamada viene de un subagente y de cuál. Cuando una herramienta no lo dice, o no documenta los campos de la llamada, la regla no se comprueba allí y sigue solo como instrucción de los agentes y las skills.

| Regla | Claude Code | Cursor | Codex | opencode |
| --- | --- | --- | --- | --- |
| R1 a R4 | Sí | Sí, en `Shell` | Sí, en `Bash` | Sí, en `shell` |
| R5 | En Bash, Read, Edit, MultiEdit, Write y Grep | En `Shell` y en la lectura de ficheros (`beforeReadFile`); en `Write` y `Grep`, no comprobada | En `Bash` y `apply_patch` | En `shell`, `read`, `write`, `edit`, `patch` y `grep` |
| R6 | Sí | Sí | Sí | Sí |
| R7 | Sí | No comprobada | Sí, en `spawn_agent` | Sí, en `subagent` |
| R8 | Sí | No | Sí, en `apply_patch` | Sí, si el evento trae el nombre del agente |

- **Cursor.** El hook se registra para `preToolUse` con `Shell`, que pasa a las reglas como una orden de Bash, y para `beforeReadFile`, que Cursor documenta con `file_path` y con el rechazo `permission: "deny"`: pasa a las reglas como una llamada `Read`, así que R5 rechaza leer `.env` con la herramienta de lectura. `beforeReadFile` solo admite `permission` y `user_message`: otra clave bloquearía la lectura, por eso su respuesta no lleva `agent_message`, y el adaptador no mira ni devuelve `content`; el directorio de trabajo sale de `cwd` o, sin él, de la primera carpeta de `workspace_roots`. Las demás herramientas de `preToolUse` (`Write`, `Grep`, `Task`, las de MCP, `Delete`) pasan sin evaluarse porque Cursor no documenta los campos de su entrada. Por eso R5 sobre `Write` y `Grep` y R7, que depende de `Task`, quedan sin comprobar: es un hueco conocido. Una llamada de un subagente trae `parent_tool_call_id`, pero no dice qué subagente es: R6 la deja pasar y R8 no se aplica. Para rechazar responde `permission: "deny"` con el motivo en `user_message` y `agent_message`; si nada rechaza, `permission: "allow"`.
- **Codex.** El hook se registra para `PreToolUse` con `Bash`, `apply_patch` y `spawn_agent`. `apply_patch` cuenta como una edición por cada fichero que añade, actualiza, borra o mueve el parche, con la ruta relativa al `cwd` de la entrada; si el parche toca varios ficheros, manda el primer rechazo. `spawn_agent` cuenta como el lanzamiento de un subagente, con su `agent_type` y su mensaje como encargo. Codex no tiene herramientas propias de lectura ni de búsqueda: lee con el shell, donde R5 ya mira. Una llamada sin `agent_id` ni `agent_type` es del chat principal; con `agent_type`, las reglas reciben ese tipo; con `agent_id` y sin `agent_type`, un tipo genérico que R6 deja pasar y R8 no trata como `code-developer`. Para rechazar devuelve `permissionDecision: "deny"` con el motivo; si nada rechaza, no escribe nada.
- **opencode.** El plugin escucha `execute.before` y rechaza lanzando un error con el motivo. Sigue el árbol de sesiones con `session.created`: la sesión raíz es el chat principal y una sesión hija es un subagente, con el nombre que trae el evento. Una sesión hija que se creó antes de cargar el plugin cuenta como principal, así que R6 podría rechazar en ella un `sleep`. Los campos que el plugin lee de cada herramienta no se han contrastado con llamadas reales de opencode.

## Cómo lee los comandos

El hook separa la orden de Bash por `&&`, `||`, `;`, `|`, `&` y saltos de línea, entra en `bash -c "…"` (también `sh`, `zsh` y `dash`, hasta tres niveles de `-c` anidados), en los paréntesis y en los grupos entre llaves (`{ …; }`), y salta el cuerpo de los heredocs. `{` y `}` solo abren y cierran un grupo cuando son una palabra sola en posición de orden: `${HOME}`, `stash@{0}` y `{a,b}` no parten la orden. Quita delante de cada orden las variables de entorno y los envoltorios (`env`, `sudo`, `time`…).

Antes de mirar el subcomando de git, quita las opciones globales (`-C ruta`, `-c clave=valor`, `--git-dir`…), así que `git -C dir push -f` cuenta como `git push -f`. En `git push` y `git add`, las opciones cortas agrupadas cuentan letra a letra: `-uf` es `-u -f` y `-uA` es `-u -A`. En `git commit`, la agrupación acaba en la primera opción que lleva valor: `-am` rechaza por `-a`, pero `-ma` es el mensaje «a». En `git push` y `git commit`, lo que va después de `--` no se lee como opción.

No es un parser de shell completo: una orden construida con variables, con `eval` o con comillas invertidas no se ve.

## Cómo funciona

- Un script de Node sin dependencias, `rules-guard.mjs`, y una regla por fichero en `rules/`. La lista de reglas activas está en el propio script. Recibe cada llamada con la forma de Claude Code; en las demás herramientas, un adaptador propio traduce la entrada a esa forma, llama a las reglas y responde en el formato de su herramienta. Los motivos de rechazo son los mismos en todas.
- No guarda estado, no cuenta tokens y no corta la sesión por tamaño de contexto ni por tiempo.
- Si el script o un adaptador falla por un error propio (entrada que no es JSON, formato inesperado), deja pasar la llamada y escribe el error por stderr. Si una regla falla, se ignora y las demás siguen.
- Decide igual si la herramienta lo lanza por una ruta que pasa por un enlace simbólico (`/var` → `/private/var` en macOS): compara las rutas reales.
- La fuente única del script y las reglas es `rules-guard-claude/.apm/hooks/scripts/`. Los subpaquetes de Cursor y Codex y la skill `setup-rules-guard` llevan una copia generada; cómo se regenera está en [MAINTENANCE.md](MAINTENANCE.md#hook-de-reglas).

Cada herramienta lo recibe por un camino distinto:

| Herramienta | Dónde va | Dónde queda registrado |
| --- | --- | --- |
| Claude Code | Subpaquete `rules-guard-claude/`, con `targets: [claude]` | `.claude/settings.json`, como hook `PreToolUse` para Bash, Read, Grep, Edit, MultiEdit, Write y la herramienta que lanza subagentes (`Agent`, antes `Task`) |
| Cursor | Subpaquete `rules-guard-cursor/`, con `targets: [cursor]`; adaptador `rules-guard-cursor.mjs` | `.cursor/hooks.json`, como hooks `preToolUse` para `Shell` y `beforeReadFile` |
| Codex | Subpaquete `rules-guard-codex/`, con `targets: [codex]`; adaptador `rules-guard-codex.mjs` | `.codex/hooks.json`, como hook `PreToolUse` para `Bash`, `apply_patch` y `spawn_agent`. Codex ejecuta los hooks del proyecto solo si el proyecto es de confianza |
| opencode | Skill `setup-rules-guard`, con el plugin y una copia de las reglas en `assets/` | `.opencode/plugins/delivery-workflow-rules-guard/`, después de ejecutar `/setup-rules-guard` |

- Cada subpaquete llega solo a su herramienta: `apm install` salta los de las herramientas que el proyecto no usa.
- Cursor también ejecuta los hooks de `.claude/settings.json`. Para que una llamada se rechace una sola vez, el hook de Claude Code sale sin responder cuando la entrada trae `cursor_version` o el entorno trae `CURSOR_VERSION`; en Cursor responde solo el hook de Cursor.
- APM no despliega hooks ni plugins de un paquete en opencode, así que `apm install` no deja nada en `.opencode/`. La persona ejecuta `/setup-rules-guard` una vez: `detect` dice si el plugin está y si su copia de las reglas está al día, `apply` lo instala y `reset` lo quita y avisa de que el ciclo no arrancará hasta otro `apply`. `apply` no pisa un fichero editado a mano: lo conserva y avisa. Tras `apm update`, `detect` dice si hace falta otro `apply`.
- Los hooks de Claude Code, Cursor y Codex vienen de paquetes dependientes, así que la aprobación de ejecutables de APM los cubre. Esa aprobación se activa con un bloque `executables:` en el `apm.yml` del proyecto, aunque esté vacío, con reglas `executables:` en la política de la organización o con una denegación personal (`apm deny --user`), que solo cuenta en esa máquina. Con la aprobación activa, `apm install` termina bien pero aparca el hook y lo dice: no queda en `.claude/settings.json`, `.cursor/hooks.json` ni `.codex/hooks.json` hasta que lo apruebes. `apm approve --pending` lista los paquetes aparcados; apruébalo con `apm approve` y el nombre que muestra, y vuelve a lanzar `apm install`. Sin esa aprobación activa, `apm install` lo instala directamente.

## Comprobarlo

En un repositorio desechable, con `apm install --target claude`, los hooks quedan en `.claude/settings.json`. Pide a Claude Code una orden prohibida de la tabla, como `git push --force`: el hook la rechaza y el mensaje nombra `launch-push`. Pide leer `.env`: se rechaza; `.env.example` se lee. Con `Mode: team`, `git push origin staging` se rechaza; con `Mode: simple`, pasa. Pide lanzar `code-tester` con un encargo sin el bloque fijo: se rechaza y el mensaje dice qué línea falta. Pide a `code-developer` que edite `README.md`: se rechaza; el mismo cambio en el chat principal pasa. Por último, lleva una issue de prueba por el ciclo completo con `/delivery-workflow`: ninguna llamada se rechaza.

En las demás herramientas, cada una en su repositorio desechable:

- **Cursor:** `apm install --target cursor` deja el hook en `.cursor/hooks.json` y no escribe los de las otras herramientas. `git push --force`, `git add -A` y `cat .env` se rechazan con el mismo mensaje que en Claude Code; `cat .env.example` pasa. Pide a Cursor leer `.env` con su herramienta de lectura: `beforeReadFile` lo rechaza con R5. Con el hook de Claude Code también instalado, la orden prohibida se rechaza una sola vez, con el formato de Cursor.
- **Codex:** confía en el proyecto y lanza `apm install --target codex`: el hook queda en `.codex/hooks.json`. `git push --force` se rechaza y `git status` pasa. Un parche sobre `.env` se rechaza; uno sobre `README.md` se rechaza si lo hace `code-developer` y pasa en el chat principal.
- **opencode:** `apm install --target opencode` no deja hook ni plugin. Ejecuta `/setup-rules-guard`: `apply` deja el plugin en `.opencode/plugins/delivery-workflow-rules-guard/` y `detect` lo da por instalado y al día. `git push --force` se rechaza y `git status` pasa.

Los tests de `tests/rules-guard.test.mjs` prueban cada regla con entradas que deben pasar y entradas que deben rechazarse, y comprueban que un fallo propio deja pasar la llamada. `tests/rules-guard-cursor.test.mjs`, `tests/rules-guard-codex.test.mjs` y `tests/rules-guard-opencode.test.mjs` prueban la traducción y la respuesta de cada adaptador; `tests/setup-rules-guard.test.mjs`, las órdenes de la skill; y `tests/rules-guard-sync.test.mjs`, que cada copia es igual a la fuente.
