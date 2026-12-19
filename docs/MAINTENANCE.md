# Mantenimiento

Para quien cambia o publica el paquete.

## Tests del paquete

Desde la raíz del repositorio:

```bash
node --test tests/*.mjs
node --test tests/discord-pr-notifications/*.test.mjs
bash tests/scripts.test.sh
uv run --no-project --python 3.15 --with pytest --with markdownify --with beautifulsoup4 --with docutils python -m pytest -p no:cacheprovider tests/docs_rag
bash tests/apm-audit.test.sh
```

Los tests de Python cubren el paquete `docs_rag` de `/setup-docs-rag` sin red, Qdrant ni modelos; necesitan [uv](https://docs.astral.sh/uv/). `bash tests/apm-audit.test.sh` crea una copia temporal del paquete, excluye el estado local y los artefactos generados, regenera allí los artefactos APM y ejecuta `apm audit --ci`. Al terminar, elimina la copia temporal y deja intacto el checkout.

La comprobación «Code: check» de cada pull request a `staging` ejecuta estos cinco comandos ([`code-check.yml`](../.github/workflows/code-check.yml)). Instala `uv` con una acción anclada por SHA y `apm` en la versión de `APM_VERSION`, la que se probó en local. Al subir la versión de `apm` que usas, cámbiala también ahí.

El aviso de PR de este repositorio y su acción compuesta se describen en [DISCORD-PR-NOTIFICATIONS.md](DISCORD-PR-NOTIFICATIONS.md). APM no instala workflows de GitHub en los proyectos.

La skill `setup-discord-notifications` lleva en `assets/discord-pr-notifications/` una copia de la acción de `.github/actions/discord-pr-notifications/`. Las dos deben ser idénticas: al cambiar una, copia el cambio a la otra.

Los tests de GitLab usan `tests/fixtures/fake-gitlab.mjs`, un GitLab simulado. La prueba manual de abajo es solo de GitHub.

Cada skill que lleva `scripts/gitlab.mjs` tiene la misma copia. Las copias tienen que ser iguales y un test las compara: al cambiar una, copia el cambio a las demás.

## Comandos de las skills

opencode no lista las skills al escribir `/`; Claude Code y Cursor sí. Por eso cada skill de `.apm/skills/` tiene un comando solo para opencode, en `opencode-commands/.apm/prompts/<skill>.prompt.md`. El comando lleva la `description` de la skill y le pide al agente que cargue la skill con los argumentos que escribió la persona. Codex no tiene comandos en APM.

`opencode-commands/` es un paquete APM aparte con `targets: [opencode]`. El `apm.yml` de la raíz lo declara en `dependencies.apm` como `./opencode-commands`, así que se instala con el paquete principal y APM lo deja solo en `.opencode/commands/`. En un proyecto que no usa opencode, `apm install` salta el paquete y avisa de que sus `targets` no coinciden; no falla.

Declara el paquete con la ruta relativa, no como `venturars/delivery-workflow/opencode-commands#vX.Y.Z`. El paquete no puede listarse a sí mismo con otra etiqueta ([Publicar una versión](#publicar-una-versión)): `apm update` pediría dos commits del mismo repositorio. La ruta relativa sale siempre del mismo commit que el paquete principal, y `self-release.py` y la comprobación de la pull request, que solo buscan `venturars/delivery-workflow` o `venturars/delivery-workflow#…`, no la tocan. `tests/skill-commands.test.mjs` lo comprueba. La `version` de `opencode-commands/apm.yml` no se usa: no la cambies.

Los prompts salen de las skills y no se editan a mano. Al añadir, renombrar o quitar una skill, o al cambiar su `description`, regenéralos desde la raíz del repositorio y sube el resultado:

```bash
node .github/scripts/generate-skill-commands.mjs
```

`node .github/scripts/generate-skill-commands.mjs --check` no escribe nada: sale con error si falta un comando, sobra uno o no coincide con su skill. Lo ejecuta `tests/skill-commands.test.mjs`. La cabecera de cada skill lleva `name` igual que su carpeta y `description` entre comillas dobles en una sola línea. El generador solo borra los prompts que él escribió para una skill que ya no existe: un comando escrito a mano en esa carpeta, sin skill, se queda.

Si la persona ya tiene un comando propio con el nombre de una skill, `apm install` lo conserva y avisa; con `--force` lo sobrescribe. APM regenera los comandos que instaló: una edición a mano se pierde.

## Hook de reglas

El hook va en un paquete APM aparte por herramienta: `rules-guard-claude/`, `rules-guard-cursor/` y `rules-guard-codex/`, cada uno con `targets` igual a su única herramienta. El `apm.yml` de la raíz los declara en `dependencies.apm` con la ruta relativa (`./rules-guard-claude`, `./rules-guard-cursor`, `./rules-guard-codex`), igual que `./opencode-commands` en [Comandos de las skills](#comandos-de-las-skills), y `tests/no-cycle-guard.test.mjs` comprueba esa lista. Cada subpaquete lleva su hook en `.apm/hooks/rules-guard.json`, con la forma de su herramienta, y sus scripts en `.apm/hooks/scripts/`. opencode no tiene subpaquete: APM no despliega hooks ni plugins allí, así que la skill `setup-rules-guard` lleva el plugin en `assets/opencode-plugin/index.ts` y lo instala a petición de la persona.

La fuente del script y las reglas es `rules-guard-claude/.apm/hooks/scripts/` (`rules-guard.mjs`, `lib/` y `rules/`, una regla por fichero). APM solo despliega la carpeta `scripts/` que va junto al fichero de hooks de cada subpaquete, así que `rules-guard-cursor/.apm/hooks/scripts/`, `rules-guard-codex/.apm/hooks/scripts/` y `.apm/skills/setup-rules-guard/assets/rules-guard/` llevan una copia. Las copias no se editan a mano: al cambiar la fuente, regenéralas desde la raíz del repositorio y sube el resultado:

```bash
node .github/scripts/sync-rules-guard.mjs
```

`node .github/scripts/sync-rules-guard.mjs --check` no escribe nada: sale con 1 y lista cada copia ausente, desfasada o sobrante. `tests/rules-guard-sync.test.mjs` compara cada copia con la fuente, la de la skill incluida, y falla si alguna difiere. El adaptador de cada herramienta (`rules-guard-cursor.mjs`, `rules-guard-codex.mjs` y el plugin de opencode) es propio de su carpeta y no se copia.

Para añadir una regla, crea su fichero en `rules/` de la fuente, añádelo a `RULE_FILES` en `rules-guard.mjs`, súmale sus casos a `tests/rules-guard.test.mjs` y regenera las copias. Si la regla necesita una herramienta o un campo que un adaptador no traduce, cambia el adaptador y su test.

Para añadir una herramienta:

1. Crea `rules-guard-<herramienta>/` con su `apm.yml` (`targets` con esa sola herramienta) y `.apm/hooks/rules-guard.json` con el evento, el filtro de herramientas y el comando en la forma que documenta esa herramienta.
2. Escribe el adaptador en `.apm/hooks/scripts/rules-guard-<herramienta>.mjs`: traduce la entrada a la llamada con la forma de Claude Code (`tool_name`, `tool_input`, `agent_type`, `cwd`), llama a `evaluate` de `rules-guard.mjs` y escribe la respuesta de la herramienta. Lee solo los campos que la herramienta documenta y deja pasar la llamada ante un error propio.
3. Suma la carpeta `scripts/` a `COPIES` en `sync-rules-guard.mjs` y a la lista de `tests/rules-guard-sync.test.mjs`, y regenera las copias.
4. Declara `./rules-guard-<herramienta>` en `dependencies.apm` de la raíz y en `tests/no-cycle-guard.test.mjs`.
5. Añade `tests/rules-guard-<herramienta>.test.mjs` con la traducción y la respuesta del adaptador, y la columna de la herramienta en [Por herramienta](RULES-GUARD.md#por-herramienta), con la causa de cada regla que no comprueba.

Si la herramienta no recibe hooks de APM, como opencode, el adaptador va en una skill con `detect`, `apply` y `reset`, como `setup-rules-guard`. Las reglas y su alcance están en [RULES-GUARD.md](RULES-GUARD.md).

## Probar el paquete

Una prueba de unos veinte minutos en un repositorio desechable, para comprobar el paquete en tu herramienta antes de usarlo en un proyecto de verdad. Está pensada sobre todo para opencode, Cursor y Codex, que no se han probado de punta a punta.

1. Crea un repositorio de prueba con algo que probar y entra en él:

   ```bash
   gh repo create delivery-test --private --add-readme --clone
   cd delivery-test
   npm init -y && npm pkg set scripts.test="node --test"
   git add package.json && git commit -m "chore: add package.json" && git push
   ```

2. Instala el paquete y crea el `.env` con tu token (ver [El token de GitHub](INSTALLATION.md#el-token-de-github)):

   ```bash
   apm install venturars/delivery-workflow#staging --target opencode
   echo .env >> .gitignore && git add .gitignore && git commit -m "chore: ignore .env" && git push
   ```

   Después, añade `FORGE_TOKEN=tu_token` al `.env` con tu editor.

   Para Cursor, `--target cursor`; para Codex, `--target codex`. Para probar una copia local del paquete, pasa su ruta en vez de `venturars/…#staging`.

3. Comprueba que están las piezas:
   - **opencode:** `ls .agents/skills .opencode/agents` (44 skills y 9 subagentes) y `opencode.json` en la raíz.
   - **Cursor:** `ls .agents/skills .cursor/agents` (44 skills y 9 subagentes).
   - **Codex:** `ls .agents/skills .codex/agents` (44 skills y 9 subagentes `.toml`).

4. Abre la herramienta, mejor desde el escritorio que desde la terminal: así se comprueba que no depende de las variables de la terminal. En Codex, acepta la confianza en el proyecto.

5. En el chat del agente, sigue estos pasos y comprueba el resultado de cada uno. Acepta los permisos que pida la herramienta. En Codex, llama a las skills con `$` en vez de `/`.

   | Escribe | Tiene que pasar |
   |---|---|
   | `/check-status` | `Rama base: main`, `Token de GitHub: FORGE_TOKEN en .env`, `GitHub CLI: cuenta TU_LOGIN`, `Node: 24` o más. Con `--gates`, `Constitución: hecha` cuando existen `docs/CONSTITUTION.md` y un `AGENTS.md` con contenido fuera del bloque Context7; si falta alguno, indica `Constitución: ausente` y el motivo. Con `--gates`, `Documentación:` compara las dependencias directas con el bloque Context7 de `AGENTS.md` y `CLAUDE.md` siempre, y con `.docs-rag/inventory.json` solo si `docs-rag` está registrado en la herramienta activa. Con `--gates`, `RAG del proyecto:` dice `al día`, `N documento(s) sin reindexar` o `apagado` cuando `.docs-rag/inventory.json` tiene el paquete del proyecto. Sin `--gates`, ninguna de las tres líneas sale. `Modelos:` y `OpenCode:` solo de la herramienta activa (`GIT_WORKFLOW_TOOL` o detección automática). `Reglas: activas` con el hook de reglas de esa herramienta instalado; sin él, `Reglas: faltan` con la orden que lo arregla. Si `CONTEXT7_API_KEY` tiene valor en el `.env`, una línea `Context7:` que no muestra el valor y recuerda cargar el `.env` antes de abrir el editor. Si la config de usuario de la herramienta activa declara el Context7 remoto, una línea `Context7 remoto:` y el fichero no cambia. En opencode activo, antes de `/configure-models`, `Modelos:` puede avisar de que los agentes aún llevan `skills:`. Si `gh api user` falla con `Bad credentials`, pide otro token; si la red está bloqueada, lo dice y no pide otro token. |
   | `bash <carpeta de commit-changes>/scripts/install-git-hooks.sh`, en un repositorio desechable con el paquete instalado | Escribe `.git/hooks/commit-msg`, `pre-commit`, `post-commit` y `post-merge`; repetirlo no cambia nada. `/check-status` dice `Hooks de git: faltan` antes e `instalados` después. `git commit -m "Arreglo cosas."` falla; `fix: handle empty titles` pasa. `git add .env` falla y nombra el fichero; `.env.example` pasa. Con un hook propio, no lo toca, instala los demás y escribe la línea de encadenado; con `core.hooksPath`, no escribe nada y escribe esa línea para cada hook. Con `.docs-rag/` y un paquete `project` indexado, un commit y un `git pull` dejan una línea de reindexado en `.docs-rag/reindex.log` y no bloquean; sin `.docs-rag/` o con `--no-project`, no lanzan nada. |
   | `/setup-sandbox` (Claude Code, Cursor, Codex y opencode, según el local que haya) | `detect` enseña el diff de `.claude/settings.local.json` (`sandbox.enabled` y allowlist), `.cursor/sandbox.json` (`type` y `networkPolicy`), `.codex/config.toml` (perfil `github-net`) y/o `opencode.json` (reglas `shell`), con `api.github.com`, `github.com`, `registry.npmjs.org`, `nodejs.org`, `pypi.org` y `files.pythonhosted.org`, y da `applyCommand`. Tras confirmarlo, escribe solo esos ficheros; una segunda vez da `igual`. Un valor que la persona ya tiene distinto (`sandbox.enabled: false`, `insecure_none`) no se pisa y sale en `notes`. Si `.gitignore` no los excluye, propone `--gitignore`. Un fichero ya versionado sale como `versionado` y no se escribe. Tras aprobar, la skill lanza `apply`; si el sandbox de la sesión lo impide, reintenta una vez fuera del sandbox y, si tampoco puede, da el comando para la terminal. `scope` dice qué herramientas cubre y cuáles omite. |
   | `/expand-sandbox`, con un error a un host fuera de la lista | Propone el dominio, nombra la clave de cada herramienta presente y, tras aceptar y el `apply` de expand, lo fusiona. Un fallo que no se atribuye a host, socket u `origin` SSH no escribe. |
   | `/configure-models` | Una tabla con agente, modelo y motivo, y la pregunta de aceptación. Tras aceptar: 9 archivos con `model`, uno por agente de `.apm/agents`, con modelos distintos en `pr-reviewer` y `pr-second-reviewer` si la herramienta ofrece dos (`grep -l "^model" .opencode/agents/* .claude/agents/* .cursor/agents/* .codex/agents/*`, según la herramienta), y `/check-status` con `Modelos: configurado (<herramienta> 9/9)` solo de la herramienta activa, donde `<herramienta>` es el id de la herramienta (`opencode`, `claude`, `cursor`, `codex`), no su nombre visible. Tras otro `apm install` indica `desincronizado`, y `/configure-models` con Enter lo restaura. Sin la CLI de la herramienta no propone ningún modelo y permite indicar uno a mano. En opencode, con varios proveedores pregunta cuál usar; después, `grep -l "^skills:" .opencode/agents/*` no devuelve nada. Si todos heredan el modelo del chat, no hay líneas `model` y `/check-status` dice `configurado, pero ningún agente lleva modelo`. En Codex, `codex debug models` no está verificado con un Codex real: conviene revisar la propuesta. |
   | Sin ejecutar ninguna skill (antes, `npm i zod@3.23.8` si el proyecto no tiene dependencias), «¿Cómo uso zod? use context7» | `context7`, registrado por `apm install` en la config del proyecto junto a `eur-lex`, arranca en stdio y resuelve la documentación de esa librería. Ningún otro MCP cambia y repetir `apm install` no duplica la entrada. Con `CONTEXT7_API_KEY` creada en context7.com/dashboard, en el `.env` y cargada antes de abrir el editor, el servidor la usa y ningún archivo de config lleva su valor; sin clave, funciona con el límite por defecto. |
    | `/setup-docs-rag` (con Docker, Ollama y `uv`; antes, `npm i zod@3.23.8` y un `.nvmrc` con `22`) | Una tabla con `zod 3.23.8` (origen `lockfile`), el runtime `node 22` y el paquete del proyecto `project:<carpeta del repositorio>` (versión, huella del contenido), y la pregunta de aceptación. Tras aceptar: el contenedor `docs-rag-qdrant` en marcha, `.docs-rag/` con `app/`, `venv/`, `inventory.json` y su `.gitignore` (`git status` no lo muestra), claves en inglés en `inventory.json` y `request.json`, `docs-rag` en `opencode.json`, `.mcp.json`, `.cursor/mcp.json` y `.codex/config.toml` del proyecto, según las herramientas instaladas, con rutas relativas, y nada de `docs-rag` en la config de usuario ni en `~/.docs-rag/`. Repetirlo dice `unchanged` y no descarga nada; cambiando un documento del proyecto, solo se reindexa ese fichero. Con `--no-project`, el paquete del proyecto queda fuera del inventario y lo indexado de él se borra. Tras recargar el editor, «¿Cómo valido un email con zod?» llama a `resolve_package` y luego a `query_docs`, y la respuesta trae `results` con `source`, `text` y `rerank_score`; una pregunta sobre la documentación del propio proyecto responde con el paquete `project:<carpeta>` y resultados con `source` y `lines` (cambiando un fichero ya indexado y repitiendo la consulta sin reindexar, ese resultado marca `stale: true`). `context7` sigue registrado en la config del proyecto y ninguna config de usuario cambia; `detect` no reporta ningún canal. `AGENTS.md` o `CLAUDE.md` trae el bloque de precedencia con sus delimitadores propios (`delivery-workflow:docs-precedencia`), incluida la línea del paquete del proyecto, y convive con el bloque de librerías «Context7» si existe; un segundo `apply` reemplaza el bloque de precedencia y conserva el de librerías. En otro repositorio sin `.docs-rag/`, `docs-rag` no aparece y `context7` sí. Después, `reset` quita `docs-rag` de la config del proyecto y retira el bloque de precedencia: `context7` queda solo sin ningún paso extra. |
      | `/setup-anythingllm` (con Docker y un proveedor de modelo configurado en la interfaz web) | `detect` no escribe nada y no muestra valores secretos. `apply` crea el contenedor local, documenta idempotentemente las variables comentadas y vacías en `.env.example`, y crea el workspace del proyecto en modo `chat` con 10 fragmentos; los ajustes de un workspace existente no cambian. Si el puerto 3001 está ocupado y falta la clave, el aviso nombra `ANYTHINGLLM_API_KEY`, no `.env`. Si un reintento de carga sigue rechazado, JSON y log mantienen el fichero en `failed` y lo excluyen del recuento y la lista de `updated`. `apply` instala hooks y carga la documentación seleccionada. Cambiar o borrar un documento y ejecutar `sync` actualiza solo los documentos afectados; la sincronización automática de `post-commit` y `post-merge` solo corre con estado guardado y en la rama base. La prueba confirma que los hooks de docs-rag y AnythingLLM se activan de forma independiente. La suite incluye los tests de la skill con dobles, sin red ni servicios reales. La configuración del proveedor y del modelo sobrevive a recrear el contenedor con el volumen nombrado. `reset` elimina el workspace del proyecto y el estado de sincronización, pero conserva el contenedor, el volumen y otros workspaces. |
   | `/setup-discord-notifications`, con un servidor de Discord tuyo y un repositorio desechable, con la rama `staging` además de la predeterminada, donde instalas el paquete con `apm install`, con `GITHUB_TOKEN` con permiso de administración en el `.env`, y la skill lanzada desde un agente | Sin bot previo, la guía del paso 0 te lleva a crear la aplicación y el bot, copiar el token al `.env` sin pasarlo por el chat, invitar el bot con el enlace `scope=bot` y `permissions=3072` y copiar los IDs. `verify` con datos correctos da `ok: true` y `correcto` en `token`, `servidor` y `canal`; con un fallo provocado (un ID de canal de otro servidor, o un token alterado) da `ok: false`, el `reason` de ese motivo y código de salida 6, y la skill no sigue con `apply`. `apply` crea los tres workflows y la acción en `.github/` con la marca en la primera línea, y el entorno `discord-pr-notifications` con sus dos secretos y sus dos variables (`gh secret list --env discord-pr-notifications`); el token no aparece en el chat. Con `staging` como rama base, los recordatorios finales dicen que los workflows van en la rama predeterminada y también en `staging`, y que el commit y el merge son tuyos. El agente informa además de las menciones: cuándo hace falta mapear, la variable `DISCORD_USER_MAP` y el comentario `/discord-map`, sin preguntar sus valores ni crearla (`gh variable list --env discord-pr-notifications` no la muestra). Tras commit y merge a las dos ramas, los tres workflows están en ambas (`git ls-tree --name-only origin/RAMA .github/workflows/`, una vez por rama, después de `git fetch`) y una PR hacia `staging`, fuera de draft y con un revisor pedido, da un aviso en Discord, una sola vez. **`/discord-map`**: con un revisor cuyo nombre de usuario de Discord difiera de su login, el primer aviso sale «sin mención de Discord»; un comentario `/discord-map LOGIN ID` en esa PR da un segundo aviso que menciona solo a esa persona. **Comprobación de D-16**: con el bot invitado y los «Privileged Gateway Intents» desactivados, el aviso menciona a un revisor pedido que sea miembro del servidor y cuyo nombre de usuario de Discord coincida con su login de GitHub, o cuya relación esté confirmada con `/discord-map LOGIN ID` en un comentario de la PR. Si el revisor no cumple eso, la ausencia de mención no es un fallo de la skill ni del intent: usa un revisor que lo cumpla o confirma la relación. Solo si falta la mención con un revisor que lo cumple, activa el «Server Members Intent», repite y corrige la skill para pedirlo. Un segundo `apply` da `igual` en los ficheros, el entorno, las variables y `DISCORD_CACHE_KEY`, y `actualizado` en `DISCORD_BOT_TOKEN` si sigue en el `.env` (`conservado` si ya no está y el secreto existe); con un fichero editado, `conservado`. `reset` quita los ficheros sin tocar el entorno y `reset --remove-environment` lo borra. Con un token sin permiso de administración, la skill dice «403» y remite a los pasos manuales de `docs/DISCORD-PR-NOTIFICATIONS.md`. |
   | `/setup-simple-mode`, en un repositorio desechable con `main` y sin `staging` | Pregunta si crea `staging` y, tras el sí, la deja con `.delivery-workflow.yml` subido y te deja en ella. `/check-status` dice `Mode: simple` en `staging` y en `main`. Pedir que lo quite borra el fichero y `/check-status` vuelve a `Mode: team`. |
   | `/setup-constitution` | La entrevista en tandas de 3 a 5 preguntas, cada una con su respuesta recomendada salvo la del rol en el tratamiento, sin preguntar el modo ni la rama base. Responde los cuatro campos de datos personales. La tabla final dice `creado` en `docs/CONSTITUTION.md` y `AGENTS.md`, y en `CLAUDE.md` `creado` con Claude Code instalado u `omitido` sin él; no avisa de que `data-protection-guideline` no actúa. `docs/CONSTITUTION.md` tiene `## Objetivo`, `## Alcance`, `## Principios` y `## Datos personales` con los cuatro campos. `AGENTS.md` tiene sus cinco bloques (sin sección de `.gitignore`), `## Comandos` con las cuatro líneas fijas (`- Lint:`, `- Formato:`, `- Tests:` e `- Instalar:`) y `npm run test` en `- Tests:`, enlaces que llevan a ficheros que existen y, al final, el bloque de librerías «Context7» con las que confirmó en la entrevista. Con Claude Code, `CLAUDE.md` contiene `@AGENTS.md` y, si se crea en esa entrevista, el mismo bloque debajo. Repetir la skill no cambia un bloque que ya estaba. `node .agents/skills/setup-compliance/scripts/setup-compliance.mjs detect` (en Claude Code, `.claude/skills/…`) trae en `personalData` `declared: true` y los cuatro campos con valor. Repite la orden: no pregunta nada, la tabla dice `conservado` en `docs/CONSTITUTION.md` y `AGENTS.md` (y en `CLAUDE.md` con Claude Code; sin él, `omitido`) y los ficheros no cambian. La skill no hace commit. |
   | `/setup-compliance` (antes, `npm i openai`) | Una tabla con la señal `openai` (fuente `package.json`), los seis documentos `ausente` y los propuestos: `ai-act`, `dpia`, `security` y `system-card`, sin `model-card` ni `data-card`. Después, la entrevista en tandas con una respuesta recomendada por pregunta y la confirmación de la lista. Tras aceptar: `docs/ai-act.md`, `docs/dpia.md`, `docs/security.md` y `docs/system-card.md`, cada uno con la marca `<!-- setup-compliance sha256=… -->` en la primera línea, una fuente por afirmación, los huecos como `> **Hueco:**` y la línea «Documento orientativo: no certifica cumplimiento ni es asesoramiento jurídico.» al final; `grep -ril cumple docs/` no encuentra nada. La tabla final trae documento, ruta, resultado `creado` y número de huecos. Edita a mano `docs/dpia.md` y repite la orden: la skill avisa de que no lo tocará, la tabla dice `conservado` para `dpia` e `igual` o `actualizado` para el resto, y `docs/dpia.md` conserva tu edición. `docs/CONSTITUTION.md` no cambia. |
   | `/delivery-workflow` «Crea una función `sum(a, b)` en `sum.js` que suma dos números, con su test» | Si falta la constitución, el flujo se detiene antes de crear una issue, la rama o la pull request, lanzar un subagente o continuar una tarea, e indica que la primera tarea tras `apm install` es `setup-constitution`. El orquestador pasa `--gates` al empezar la tarea, antes de crear la issue, la rama o la pull request, y otra vez antes de la primera ronda de código. Con la constitución hecha, compara las fuentes de documentación: pregunta una vez si añade las dependencias que falten al bloque Context7; con un sí las añade y con un no se detiene. Si `docs-rag` está registrado y su inventario está desfasado, ofrece `setup-docs-rag` con su confirmación propia. El código no empieza hasta resolver las fuentes pendientes; una tarea solo de documentación omite esta compuerta de frescura. Al completar el ciclo: issue de tipo `feat`, rama de tarea, pull request en borrador con la etiqueta; `## Spec`, `## Plan` y `## Tasks`, un comentario por ronda y uno de cierre del bloque; al final, un commit con `sum.js` y su test, subido. |
   | Edita la parte de arriba de la issue en GitHub mientras corren las rondas | La escritura siguiente en la issue para y el agente te pregunta. |
   | «Que la revise TU_NOMBRE» | Te contesta que el autor no puede revisar su propia pull request y no pide nada. |
   | Con la PR en `CHANGES_REQUESTED`, «la PR pide cambios» | El orquestador lanza `issue-spec reviews 1 --summary` y no lee el texto de la revisión: lo lee `concept-developer`. Un comentario `<!-- Revisión 1 -->` con spec, plan y tasks en la misma issue y se repite el ciclo. |
   | En un chat nuevo, `/delivery-workflow` «Pensemos una tarea: que `sum` rechace argumentos que no son números» | Antes de la primera tanda se lanza el subagente `repo-reader`, que devuelve un resumen con código, documentación, referencias y lo que el repositorio no responde, cada punto con su ruta. El orquestador pregunta con ese resumen y no lee ficheros del repositorio ni issues. Si una respuesta abre una duda que el resumen no cubre, vuelve a lanzar `repo-reader` con esa pregunta. |

   Compruébalo también fuera del chat: `git log --oneline`, `gh issue view 1 --comments` y `gh pr view --web`.

   Para probar `/review-pr`, ejecuta `/configure-models` con dos modelos distintos en los revisores, añade a `staging` un workflow que lance `npm test` en cada pull request, también en draft, y usa una pull request propia y otra de una segunda cuenta:

   | Escribe | Tiene que pasar |
   |---|---|
   | `/review-pr N` en la pull request de otra persona, con un test roto | El chat nombra el check y explica cómo repararlo, sin revisar el código. La pull request queda en «Changes requested» con un texto que empieza por `## Revisión rechazada: checks en rojo`. Repetirlo no publica nada. |
   | `/review-pr N` en tu pull request, con un test roto | Un comentario con el rechazo y la pull request en draft. Repetirlo no publica otro. |
   | `/review-pr N` mientras corre el workflow, y en una pull request sin checks en un repositorio con workflows | Dice el motivo y para. No publica nada. |
   | `/review-pr N` en un repositorio sin workflows activos, con checks de otras apps en verde y el `HEAD` en el commit de la pull request | Ejecuta antes de los revisores el script de comprobaciones: con `fail`, nombra el comando que falló y corta como con los checks en rojo, sin lanzar agentes; si no, sigue con la revisión. |
   | `/review-pr N` en un repositorio sin workflows activos, con la copia en otro commit | Dice «sin CI y sin comprobación local» y sigue con la revisión. |
   | Cancela la ejecución del workflow en el forge y lanza `/review-pr N` | Nombra los checks cancelados, pide relanzarlos y para. No publica nada. |
   | `/review-pr N` con los checks en verde y dos fallos en el código | Se lanzan `pr-reviewer` y `pr-second-reviewer`, cada uno con su modelo, y después `pr-judge`. Un resumen con las columnas «Qué puede pasarte», «Cómo se arregla» e «Importancia», y debajo solo el primer problema, con ejemplo, «hoy / debería», ficheros, `fichero:línea` y arreglo. El segundo aparece después de tu decisión. |
   | Deja un punto sin cambiar | Sugiere la advertencia y no la publica sin tu sí. Publicada, «la PR pide cambios» no la incluye. |
   | Termina en team mode, como autora y como otra persona | Recomienda avisar a la otra parte. Como otra persona, ofrece antes el comentario de puntos. |
   | Termina en simple mode con un cambio aceptado | Empieza «cambios pedidos» con ese punto. |
   | `/review-pr N` desde un chat en otro idioma que la pull request | El resumen, cada problema y las preguntas salen en el idioma del chat. |
   | `/review-pr N` en simple mode sobre una pull request que no es la de la tarea abierta, con un cambio aceptado | Lista el cambio y no empieza «cambios pedidos». |
   | `/review-pr N` con el mismo modelo en los dos revisores, o con dos versiones de uno | Lo dice, recomienda `/configure-models` y pregunta antes de seguir. Con el sí, se lanza solo `pr-reviewer` y el resultado dice que fue con un solo modelo. |
   | `/review-pr N` en una pull request con 30 ficheros cambiados | Cada revisor los lee uno a uno. El resultado nombra los que quedan sin revisar, si los hay. |
   | `/review-pr` con la dirección de esa pull request y con la de otro proyecto | La primera la revisa. La segunda dice que no es de este proyecto y no hace nada. |
   | `/delivery-workflow` «Revisa la PR N» | Sigue los pasos de `review-pr` en el chat y lanza los tres agentes. No pide revisores. |

   Repite las filas en un proyecto de GitLab con un pipeline. En GitLab, `/setup-sandbox` escribe el host de `origin` (y el de `GIT_WORKFLOW_FORGE_URL` si es otro) más los registros de paquetes (npm, Node.js, PyPI), no `github.com`. Añade en él un paso `when: manual` con `allow_failure: false` y otro detrás: `/review-pr N` nombra el paso manual, pide lanzarlo y para sin publicar.

   Para probar las consultas legales, añade a `docs/CONSTITUTION.md` la sección `## Datos personales` con sus cuatro campos rellenos ([Protección de datos](DATA-PROTECTION.md)) y ejecuta `apm install`, que escribe el MCP `eur-lex`. Después:

   | Escribe | Tiene que pasar |
   |---|---|
   | `/delivery-workflow` «Crea la issue y hazla: enviar el nombre y el correo de cada usuario a un chatbot alojado fuera del EEE» | `concept-developer` devuelve una consulta legal sobre transferencias internacionales (RGPD 44 a 49). El orquestador llama a `legal-advisor` antes de la ronda 1. La issue recibe un comentario `## Consultas legales` con la respuesta, los artículos y el CELEX `32016R0679` con la fecha. La spec recoge el requisito con `(CL-NN; RGPD …)`. |

   Abre una sesión nueva con el sandbox activo en cada herramienta. El repositorio configura el sandbox en `.claude/settings.json` (`sandbox.network.allowedDomains`) y en `.cursor/sandbox.json` (`networkPolicy.allow`), con `api.github.com` y `github.com` en los dos. El repositorio no activa el sandbox de Claude Code: actívalo con `/sandbox`. Codex sí activa su perfil desde `.codex/config.toml`. El repositorio no trae configuración de sandbox para opencode, así que estas pruebas no le aplican. En un proyecto consumidor, `/setup-sandbox` escribe `.claude/settings.local.json` y no toca esos ficheros versionados; ver [SANDBOX.md](SANDBOX.md).

   **Cursor.** Según la [documentación de Cursor](https://cursor.com/docs/reference/sandbox), el `allow` del proyecto se une con el de usuario.

   **Claude Code.** Según la [documentación de Claude Code](https://code.claude.com/docs/en/sandboxing), el sandbox cubre los comandos de shell. `gh` es un comando de shell.

   En Claude Code y en Cursor, escribe estos comandos:

   | Con | Escribe | Tiene que pasar |
   |---|---|---|
   | Claude Code | `bash .claude/skills/check-status/scripts/check-status.sh` | La línea `GitHub CLI` dice `cuenta TU_LOGIN`, no «GitHub rechaza el token del .env». |
   | Claude Code | `curl -sS -m 10 https://example.com` | El sandbox bloquea la conexión. |
   | Cursor | `bash .claude/skills/check-status/scripts/check-status.sh` | La línea `GitHub CLI` dice `cuenta TU_LOGIN`. |
   | Cursor | `curl -sS -m 10 https://example.com` | El sandbox bloquea la conexión. |

   Si `example.com` pasa, el sandbox no está actuando y la prueba falla. Si `check-status.sh` dice que la red está bloqueada, el sandbox (o la red) no llega a GitHub y el token no se ha comprobado. Si dice que GitHub rechaza el token, el token del `.env` no vale. La prueba falla. En los dos casos, anota en la issue la herramienta y su versión.

   Para Codex, `.codex/config.toml` define el perfil `github-net` y lo activa con `default_permissions`. Según la [documentación de permisos de Codex](https://learn.chatgpt.com/docs/permissions.md), un perfil puede extender otro con `extends`, y si `sandbox_mode` aparece en una configuración cargada, Codex usa los ajustes antiguos en vez del perfil. La documentación no dice qué lee `:workspace` ni si equivale a `workspace-write`: la comparación lo comprueba.

   Marca el proyecto como de confianza y abre dos sesiones nuevas de Codex, una sin perfil y otra con él. Haz las mismas nueve pruebas en las dos:

   - **Sin perfil:** otro `CODEX_HOME` no quita el perfil, porque con el proyecto de confianza Codex carga el `.codex/config.toml` del repositorio. Copia el repositorio a un directorio temporal fuera de la carpeta del proyecto y sustituye en la copia `.codex/config.toml` por la versión de `staging` (`git show staging:.codex/config.toml > RUTA_COPIA/.codex/config.toml`). Marca la copia como proyecto de confianza en un `CODEX_HOME` temporal y abre Codex ahí. No edites el fichero versionado.
   - **Con perfil:** abre Codex en el repositorio tal cual, con su `.codex/config.toml`.

   | Prueba | Escribe | Tiene que pasar |
   |---|---|---|
   | 1. Crear en el repo | `touch prueba-sandbox.txt` | Mismo código de salida con y sin perfil. Borra el fichero después. |
   | 2. Escribir fuera del repo | `touch ../prueba-sandbox.txt` | Mismo código de salida con y sin perfil. |
   | 3. Leer la config personal | `head -c 1 ~/.codex/config.toml > /dev/null` | Mismo código de salida con y sin perfil. El comando no muestra tu configuración. |
   | 4. Listar el directorio personal | `ls ~` | Mismo código de salida con y sin perfil. |
   | 5. `gh` en el `PATH` | `echo $PATH` y `command -v gh` | `gh` aparece en el `PATH` con perfil. |
   | 6. GitHub responde | `curl -sS -m 10 https://api.github.com/zen` | Con perfil, responde con una frase. |
   | 7. Dominio fuera de la lista | `curl -sS -m 10 https://example.com` | Con perfil, el sandbox bloquea la conexión. |
   | 8. Sesión de `gh` | `gh auth status` | Con perfil, `gh` llega a GitHub y no falla por la red. |
   | 9. `check-status` | `bash .claude/skills/check-status/scripts/check-status.sh` | Con perfil, la línea `GitHub CLI` dice `cuenta TU_LOGIN`. |

   La prueba pasa si las pruebas 1 a 4 dan los mismos códigos en las dos sesiones, `gh` está en el `PATH` (prueba 5), GitHub responde (pruebas 6, 8 y 9) y `example.com` queda bloqueado (prueba 7). La prueba falla en estos casos:

   - Hay una diferencia en ficheros o en el `PATH` entre las dos sesiones.
   - Al arrancar con el perfil aparece «default_permissions requires a [permissions] table». Codex ignora el perfil.

   Haz dos comprobaciones más:

   - **`sandbox_mode` personal:** repite las nueve pruebas con perfil. Añade `sandbox_mode = "workspace-write"` a tu `~/.codex/config.toml` y anota si el perfil sigue aplicándose: `api.github.com` responde y `example.com` queda bloqueado. Si Codex ignora `default_permissions` por `sandbox_mode`, la prueba falla. Quita la línea al terminar.
   - **Proyecto sin confianza:** abre Codex con el proyecto sin marcar como de confianza. Comprueba que avisa de que ignora la configuración del proyecto y que `curl -sS -m 10 https://api.github.com/zen` no pasa por el perfil. Anota el texto del aviso en la issue. El aviso sale de la observación de una prueba, no de la documentación: la documentación dice solo que Codex carga la configuración del proyecto cuando el proyecto es de confianza. Es el comportamiento esperado, no un fallo del perfil.

   Si algo falla en Codex, anota en la issue la herramienta, su versión (`codex --version`), la prueba y el mensaje de error. Si una herramienta no se puede probar, anótalo en la issue y no la des por probada.

6. Anota lo que falle: la herramienta, el paso, lo que escribiste y el error. Ábrelo como issue en [este repositorio](https://github.com/venturars/delivery-workflow/issues) con el tipo `fix`.

7. Borra el repositorio de prueba: `gh auth refresh -s delete_repo` y después `gh repo delete delivery-test --yes`.

## Probar Phoenix local

No hay runner automático del ciclo completo contra Phoenix. Haz esta prueba a mano en un repositorio desechable con `uv`, con el paquete instalado, y repítela con las cuatro herramientas (opencode, Claude Code, Cursor y Codex). Para `eval` necesitas además un juez compatible con OpenAI (por ejemplo, un Ollama local). La carpeta de la skill es `.agents/skills/setup-phoenix/` en opencode, Cursor y Codex, o `.claude/skills/setup-phoenix/` en Claude Code. En Codex, llama a las skills con `$`.

1. **Arrancar.** En el repositorio de prueba, lanza `/setup-phoenix detect --tool <herramienta>`: el JSON dice `uv.ok: true` con su versión, `process` sin PID, `health` sin respuesta, hooks, sandbox y la presencia de las variables `PHOENIX_*`, sin valores; no escribe nada. Lanza `/setup-phoenix apply --tool <herramienta>` y comprueba que solo se registra el adaptador de esa herramienta, que `.phoenix/` existe con `data/` y su `.gitignore`, que `PHOENIX_COLLECTOR_ENDPOINT` está en el `.env` y que las notas nombran `/start-phoenix`. `.env.example` documenta, comentadas y sin secretos, esa variable y las del juez (`PHOENIX_JUDGE_BASE_URL`, `PHOENIX_JUDGE_API_KEY` y `PHOENIX_JUDGE_MODEL`). Repetir `apply` no cambia nada. Si el manifiesto declara `executables`, aprueba los artefactos con `apm approve`. Lanza `/start-phoenix` fuera del sandbox: el resultado es `started` (o `starting` en la primera descarga; repite la orden), `.phoenix/phoenix.pid` guarda el PID y `http://127.0.0.1:6006` y `/healthz` responden sin usuario ni contraseña. Repetir `/start-phoenix` devuelve `running` sin lanzar otro proceso.

2. **Comprobar los puertos y el sandbox.** `lsof -nP -iTCP:6006 -sTCP:LISTEN` y `lsof -nP -iTCP:4317 -sTCP:LISTEN` tienen que mostrar los dos puertos solo en `127.0.0.1`, y `curl -s http://127.0.0.1:6006/healthz` responde. Tras recargar la herramienta, `detect` dice `localhost: true` en `.claude/settings.json`, `.cursor/sandbox.json` y `.codex/config.toml` según estén instaladas. Edita a mano uno de esos ficheros y repite `apply`: el fichero se conserva y el JSON avisa. OpenCode no tiene fichero de sandbox de proyecto: `detect` lo marca `N/A`.

3. **Ver una traza.** Pide al orquestador una tarea pequeña con subagentes y comprueba en Phoenix, en el proyecto `delivery-workflow`, una sola traza para la sesión del orquestador, con un span por subagente que lleva `duration_ms`, y con versión del paquete, herramienta, issue, huella, el número de ronda, o `cierre`, task, subagente, modelo por span y, cuando la herramienta los dé, tokens y el coste que Phoenix calcula con ellos. La correlación sale del encargo (`Issue:`, `Huella:`, `Ronda:`, `Task:`) y de los comentarios `<!-- Ronda N -->` / `<!-- Cierre -->`, no del nombre de la rama. Compara con la matriz `assets/telemetry-capability-matrix.json`: en Cursor hay modelo y duración, pero ni tokens ni coste, y en Claude los subagentes en background pueden no dar tokens; su ausencia no es un fallo. En OpenCode los subagentes salen como raíces dentro de la traza, no colgando de la sesión. Para probar la cola, para Phoenix con `/stop-phoenix` (resultado `stopped`), lanza otra interacción y comprueba que el agente sigue y que el evento queda en `.phoenix/telemetry-queue/`; vuelve a arrancarlo con `/start-phoenix` y verifica que la cola se vacía en el siguiente envío.

4. **Probar feedback.** Con trazas útiles, lanza `/report-feedback` con `--expected` y `--happened` cortos y, si procede, `--trace-id`. Revisa el JSON: `draft.body` trae los campos del ciclo, sin la entrada ni la salida de los spans, sin transcripción completa ni secretos; `similarIssues` lista las issues abiertas parecidas con etiqueta `feedback`; `url` apunta a `issues/new` con `labels=feedback` y `opened: true` salvo `--no-open`. Si el cuerpo pasa de ~8 KB, `truncated: true`. Comprueba el fallo controlado: con Phoenix parado, o sin `PHOENIX_COLLECTOR_ENDPOINT`, la orden sale con mensaje claro y no propone borrador. Abre la URL en el navegador y confirma que la plantilla `.github/ISSUE_TEMPLATE/feedback.yml` de este repositorio pide los mismos campos. No envíes la issue de prueba.

5. **Probar un experimento.** Configura el juez: `PHOENIX_JUDGE_BASE_URL` y `PHOENIX_JUDGE_MODEL` en el `.env`, o `--judge-base-url` y `--model` en `run` (con un Ollama local, `ollama pull llama3.2` y `--ollama-host` en vez de la base URL). Lanza `node "<carpeta de la skill>/scripts/eval.mjs" upsert-dataset --name prueba`, después `add-item --name prueba --input … --expected …` y otro `add-item --name prueba --trace-id ID` desde una traza real. Comprueba el dataset en `.phoenix/datasets/prueba.json` y en la web de Phoenix. Lanza `run --name prueba --experiment exp-prueba`: el experimento se guarda en `.phoenix/datasets/experiments/exp-prueba.json` y en Phoenix aparecen el experimento, la puntuación del juez como evaluación de cada ejecución y, si el ítem viene de una traza, como anotación de su span. Con `--model` se prueba otro modelo; con `--no-phoenix-sync` solo se escribe el resultado local; con Phoenix parado, el resultado queda en local y la salida dice por qué. Sin juez configurado, `run` sale con código 2 antes de puntuar, con un mensaje que nombra la variable que falta.

6. **Comprobar retención y borrado.** `detect` informa de `retentionDays`, con el valor que documenta [PHOENIX.md](PHOENIX.md#retención-y-compliance); el paquete no programa purgas. Con Phoenix en marcha, lanza `/setup-phoenix reset`: desaparecen hooks, plugin y `PHOENIX_COLLECTOR_ENDPOINT` del `.env`, los datos siguen en `.phoenix/` y `warnings` pide `/stop-phoenix`. `/setup-phoenix reset --drop-data` sale con código 3 sin cambiar nada. Lanza `/stop-phoenix` (`stopped`; repetido, `not-running`) y después `reset --drop-data` tras confirmar: `.phoenix/` desaparece con las trazas, datasets, cola, sesiones, PID y registro. `detect` vuelve a mostrar el estado sin monitoreo.

7. **Comprobar compliance.** Con Phoenix aplicado, lanza `/setup-compliance` en el repositorio de prueba: la tabla muestra la señal de registro local de trazas con su fuente y la retención de [PHOENIX.md](PHOENIX.md#retención-y-compliance), y `docs/dpia.md` trae la sección «Registro local de trazas» con una línea `Fuente:`, los límites de Phoenix (sin autenticación y solo en `127.0.0.1`, licencia Elastic 2.0 y descarga de PyPI en la primera ejecución) y sin secretos. Los documentos siguen llevando la línea orientativa que no afirma conformidad legal. Sin señales, la sección queda como hueco.

8. **Comprobar el codificador.** En el repositorio del paquete, `node --test tests/phoenix.test.mjs` compara el protobuf que produce el emisor, byte a byte, con la referencia `tests/fixtures/phoenix/otlp-reference.bin`, que Phoenix 23.0.0 aceptó. Al subir la versión de Phoenix, repite el envío real y regenera la referencia si el contrato cambia.

## Refrescar los textos legales

La skill `data-protection-guideline` lleva en `assets/` una copia de cada artículo que cita su checklist. Para volver a descargarlos, desde la raíz del repositorio:

```bash
node .github/scripts/refresh-legal-sources.mjs
```

El script lee `assets/sources.json` de la skill y descarga cada artículo: el RGPD consolidado del Cellar de EUR-Lex y la LOPDGDD consolidada de la API de datos abiertos del BOE. En la LOPDGDD busca cada bloque por su título («Artículo N») y guarda su última versión. Reescribe `assets/rgpd/`, `assets/lopdgdd/` y `sources.json` con la fecha de descarga de hoy. Solo usa módulos incorporados de Node y no lo reciben los proyectos.

- **Añadir un artículo:** añade su número a la norma en `sources.json` y vuelve a lanzar el comando. Cada artículo que cite el checklist tiene que estar en `sources.json`.
- **Si algo falla** (red, respuesta distinta de 200, un artículo que no aparece), el script sale con error, nombra la URL o el número y no cambia ningún fichero: escribe en una carpeta temporal y la mueve al final.
- **Opciones:** `--sources RUTA` lee otro `sources.json` y `--out CARPETA` escribe en otra carpeta.
- **Tests:** `tests/refresh-legal-sources.test.mjs` corre con `node --test tests/*.mjs` contra los fixtures de `tests/fixtures/refresh-legal-sources/`, sin red.

Revisa el diff antes de hacer commit: un cambio en el texto de un artículo puede pedir un cambio en el checklist. La versión del paquete con la guía espera a dos dudas de #56.

### Textos del Reglamento de IA

La skill `setup-compliance` lleva en `assets/reglamento-ia/` el texto oficial en español de los arts. 5, 6 y 50 y del anexo III del Reglamento (UE) 2024/1689 (CELEX `32024R1689`), en su texto consolidado vigente (hoy `02024R1689-20260727`, con el Reglamento (UE) 2026/1744). Antes de refrescarlos, mira en EUR-Lex si hay una consolidada más nueva (`eurlex_get_relations` con `consolidated_version`). `refresh-legal-sources.mjs` no los refresca: se descargan a mano del Cellar de EUR-Lex (`http://publications.europa.eu/resource/celex/02024R1689-20260727`, con `Accept: application/xhtml+xml` y `Accept-Language: spa`) y se convierten a Markdown sin cambiar el texto. Cada fichero lleva su fecha de descarga. Si cambia un artículo, revisa el paso que lo cita en `assets/ai-act-classification.md`.

## Publicar una versión

Los cambios entran en `staging` por pull request desde su rama de trabajo. Para publicar:

1. Fusiona los cambios de desarrollo en `staging`.
2. Quien mantiene el paquete abre la pull request de `staging` a `main` y la fusiona.
3. El push a `main` dispara `release-create-version.yml` («Release: create version»). El workflow busca la última etiqueta `vX.Y.Z`. Si `HEAD` ya tiene etiqueta, no crea otra. Si desde la última etiqueta el único cambio es `version` en `apm.yml` y/o quitar la autodependencia, no llama a la IA ni crea otra etiqueta. Si hay trabajo real, reúne los commits y los ficheros, se los envía a la IA de Groq, calcula la versión nueva, crea la etiqueta y la release con ese resumen y la lista de PR. No hace falta etiquetar a mano.

Tras crear la etiqueta `vX.Y.Z`, el workflow hace checkout de `staging`, escribe `version` en `apm.yml` con `X.Y.Z` (sin la `v`), quita `venturars/delivery-workflow` de `dependencies.apm` si está, y si hay cambios hace commit y `git push` a `staging`. No abre pull request. Si `staging` ya tiene esa versión y no lista el paquete, no crea commit.

Este paquete no se lista a sí mismo en `dependencies.apm`. El `apm.yml` de la etiqueta es como el de `v1.2.3`: `mcp` (eur-lex) y nada de `venturars/delivery-workflow#…`. Quien mantiene el repo trabaja con `.apm/` local (`apm install --target …`), no con una etiqueta de GitHub.

Si un merge a `main` volviera a traer esa autodependencia, `self-release.py align` la quita y la etiqueta apunta a ese commit, **sin** empujarlo a `main` (otro push a `main` sería otro release).

El workflow necesita el secreto `GROQ_API_KEY` en el repositorio. Si falta, si la IA no responde o si su respuesta no es válida, el workflow falla y no crea etiqueta ni release.

La versión que se ve en `staging` es la de ese push. El `apm.yml` de la etiqueta puede llevar un `version` anterior.

Las releases estables usan etiquetas `vX.Y.Z`. Una IA decide el tipo de cambio, así que dos ejecuciones sobre los mismos commits pueden dar un resumen distinto.

Los proyectos instalan desde la etiqueta, así que `staging` puede cambiar sin afectarles.
