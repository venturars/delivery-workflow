# Monitoreo local con Phoenix

`/setup-phoenix` activa de forma opcional un Phoenix privado en el equipo para ver las trazas del ciclo de agentes. Sin lanzarlo, el paquete no cambia: no hay proceso de Phoenix, ni hooks o plugin de telemetría, ni variables `PHOENIX_*`, ni carpeta `.phoenix/`.

Phoenix 23.0.0 corre con `uvx arize-phoenix==23.0.0 serve` y necesita `uv`, que instala la persona. Escucha solo en `127.0.0.1`, sin usuario ni contraseña, sin analítica del producto y sin peticiones a internet por su cuenta. No hay servicio en la nube.

## Cuándo usarlo

- **Ver una ronda:** una traza por sesión del orquestador, con un span por subagente.
- **Comparar modelos:** latencia, tokens y el coste que Phoenix calcula con ellos.
- **Medir cambios de prompts o de la rúbrica:** datasets y experimentos con `eval.mjs`.
- **Reportar feedback:** un borrador con evidencia enmascarada con `/report-feedback`.
- **Compliance:** el registro local de trazas, con retención de 30 días, que citan la DPIA y la ficha del sistema.

## Activar, comprobar y desactivar

Las órdenes se lanzan desde la raíz del proyecto. Las skills están en `.agents/skills/` en OpenCode, Cursor y Codex, y en `.claude/skills/` en Claude Code. Cada script escribe JSON por stdout con claves en inglés.

| Orden | Qué hace |
| --- | --- |
| `/setup-phoenix detect --tool T` | Lee sin escribir: `uv` y su versión, el proceso guardado (PID y si vive), `GET /healthz`, hooks o plugin, sandbox, presencia de `PHOENIX_*` sin valores, `.phoenix/` y la retención de 30 días. |
| `/setup-phoenix apply --tool T` | Deja `.phoenix/` con `data/` y un `.gitignore` con `*`, escribe `PHOENIX_COLLECTOR_ENDPOINT` en el `.env`, documenta las variables en `.env.example`, añade `localhost` y `127.0.0.1` al sandbox y registra solo el adaptador de `T`. No arranca Phoenix ni llama a `uv`. |
| `/start-phoenix` | Lanza Phoenix en segundo plano, en su propio grupo de procesos, con el PID en `.phoenix/phoenix.pid` y la salida en `.phoenix/phoenix.log`, y espera a `/healthz` hasta `--timeout` (90 s). Código 0: `started`, `starting` o `running`. Código 2: falta `.phoenix/`. Código 3: `uv-missing`, sin instalar nada; `install` trae el instalador oficial. Código 4: `port-in-use` o `exited`. |
| `/stop-phoenix` | Envía `SIGTERM` al grupo del PID guardado, espera hasta 10 s, envía `SIGKILL` si sigue y borra el PID. Devuelve `stopped`, `stale` (el PID ya no vivía) o `not-running`; `invalid-pid` sale con código 4 sin enviar señales. No borra datos. |
| `/setup-phoenix reset` | Quita hooks o plugin, revierte el sandbox y retira `PHOENIX_COLLECTOR_ENDPOINT` del `.env`; conserva `.phoenix/`. Con `--tool`, solo quita el adaptador y el sandbox de esa herramienta; la variable y `.phoenix/` siguen. No para Phoenix: si sigue vivo, `warnings` pide `/stop-phoenix`. |
| `/setup-phoenix reset --drop-data` | Además borra `.phoenix/` de inmediato: datos, datasets, cola, sesiones, PID y registro. La skill pide confirmación. Con Phoenix vivo sale con código 3 sin cambiar nada; un borrado fallido, con código 5. Con `--tool` no borra nada ni avisa (`data.dropped` sale `false`): para borrar los datos se usa sin `--tool`. |

`--tool` es `opencode`, `claude`, `cursor` o `codex`, la misma que en `apm install --target`. `apply` quita los adaptadores que la skill registró antes para otras herramientas: Cursor importa los hooks de `.claude/` y duplicaría los eventos. Con dos herramientas en el mismo proyecto, la telemetría va con la última a la que aplicaste `apply`. `--root RUTA` elige la raíz; una opción desconocida sale con código 2. Tras `apply` o `reset`, recarga la herramienta. Si APM tiene activo el gate de `executables`, aprueba los artefactos con `apm approve venturars/delivery-workflow` o `apm approve --pending`. `apply` guarda el hash de cada fichero que escribe y conserva, con aviso en `warnings`, los hooks, el sandbox o el plugin editados a mano.

`/start-phoenix` fija este entorno sobre el heredado: `PHOENIX_HOST=127.0.0.1`, `PHOENIX_PORT=6006`, `PHOENIX_ENABLE_AUTH=false`, `PHOENIX_TELEMETRY_ENABLED=false`, `PHOENIX_ALLOW_EXTERNAL_RESOURCES=false` y `PHOENIX_WORKING_DIR` con la ruta absoluta de `.phoenix/data/`. La web y la API (6006) y el receptor gRPC (4317) escuchan solo en `127.0.0.1`; dos proyectos a la vez chocan en el 6006.

La orden se lanza fuera del sandbox de la herramienta: el proceso sigue vivo al terminar y `uv` escribe su caché fuera del proyecto. La primera ejecución descarga `arize-phoenix` y sus dependencias de `pypi.org` y `files.pythonhosted.org`, ya permitidos en el sandbox de `setup-sandbox`, y un Python de 3.11 a 3.15 si no hay ninguno; si tarda más que la espera, el resultado es `starting` y basta con repetir la orden.

`apply` no añade dominios ni `allowLocalBinding` al sandbox: en Claude Code esa clave dejaría a cualquier orden del sandbox hablar con servicios locales sin autenticación, como este Phoenix. Las listas de red que sí toca son `sandbox.network.allowedDomains` de `.claude/settings.json`, `networkPolicy.allow` de `.cursor/sandbox.json` y `[permissions.github-net.network.domains]` de `.codex/config.toml`. OpenCode no tiene allowlist de proyecto. En Codex, los hooks de proyecto solo corren si el proyecto es de confianza.

| Variable del `.env` | Uso |
| --- | --- |
| `PHOENIX_COLLECTOR_ENDPOINT` | Interruptor de envío y dirección del colector, `http://127.0.0.1:6006` por defecto. Vacía o ausente, nada envía. |
| `PHOENIX_JUDGE_BASE_URL` | Punto de acceso compatible con OpenAI del juez de `eval.mjs`. Sin valor por defecto. |
| `PHOENIX_JUDGE_API_KEY` | Credencial opcional del juez; se envía como `Bearer`. |
| `PHOENIX_JUDGE_MODEL` | Modelo del juez. Sin valor por defecto. |

`apply` escribe solo la primera; las cuatro quedan comentadas y sin secretos en `.env.example`. El proyecto de Phoenix es siempre `delivery-workflow`.

## Límites por herramienta

Cada evento es un span OTLP en protobuf, serializado por `scripts/telemetry/protobuf.mjs` sin dependencias y enviado a `{PHOENIX_COLLECTOR_ENDPOINT}/v1/traces` con `x-project-name: delivery-workflow` y sin cabecera de autenticación. El span se llama `herramienta/evento`, o `herramienta/subagente` si el evento no trae nombre, y lleva `openinference.span.kind=AGENT`, `session.id` (la sesión raíz del orquestador), `gen_ai.request.model`, `gen_ai.usage.input_tokens` y `gen_ai.usage.output_tokens` si la herramienta los da, `input.value` y `output.value` enmascarados, y `metadata.tool`, `issue`, `huella`, `round` (número de ronda o `cierre`), `task`, `subagent`, `package_version`, `harness_event` y `duration_ms`. No lleva coste ni otros metadatos.

La correlación sale de las líneas `Issue:`, `Huella:`, `Ronda:` y `Task:` del encargo, no del nombre de la rama. `scripts/telemetry/correlation.mjs` calcula el `traceId` desde la sesión raíz y resuelve las sesiones hijas con `.phoenix/telemetry-sessions/_roots.json`. Cada subagente tiene un `spanId` estable; su arranque no se envía, solo guarda la hora.

`send.mjs` sustituye por `[REDACTED]` los tokens de GitHub, GitLab y OpenAI, las cabeceras `Bearer` y los valores del `.env` de ocho o más caracteres; el resto de `input.value` y `output.value`, que puede llevar datos personales, se guarda sin otro filtro. Si Phoenix no responde, el evento queda en `.phoenix/telemetry-queue/` y sale en el siguiente envío; el script sale siempre con código 0.

Lo que observa cada herramienta lo fijan `assets/telemetry-capability-matrix.json` y `assets/adapter-design.json`, sin paridad inventada:

| Herramienta | Registro | Subagente, modelo y tokens | Límite |
| --- | --- | --- | --- |
| Claude Code | Hooks en `.claude/settings.json`, async en telemetría. | `agent_type` y `agent_id`. El encargo sale de `agent_transcript_path` en `SubagentStop` (primeros 64 KiB y valores válidos de las cuatro claves) y de `tool_input.prompt` en `PostToolUse` del tool `Agent`. El modelo, de `SessionStart`, de los cambios de modelo o de `PostToolUse` de `Agent`. Los tokens, de `PostToolUse` de `Agent` si el subagente terminó en primer plano; si el hook no trae uso, de los mensajes nuevos de la transcripción, con offsets en `.phoenix/transcript-offsets/`: `transcript_path` en `Stop`, `SessionEnd` y `PostToolUse`, y solo `agent_transcript_path` en `SubagentStop`. | `SubagentStart` no trae el encargo y `SubagentStop` no trae uso. Sin transcripción legible, el span va sin tokens y con las claves del estado de sesión, que solo sustituye un bloque nuevo; lo leído de la transcripción no va al estado. Claude no pasa las variables `OTEL_*` a los hooks. |
| Cursor | Hooks en `.cursor/hooks.json`. | `subagent_id`, `subagent_type`, texto `task`, modelo y duración. | Sin tokens ni coste. Sin async: el script encola y sale. Sus tipos de subagente no son los nombres `.agent.md` del paquete. |
| Codex | Hooks en `.codex/hooks.json`; proyecto de confianza. | `agent_type`, `agent_id`; modelo y `token_usage` desde `PostModelRequest`. | `SubagentStop` sin tokens; `Stop` espera JSON en stdout. Codex ignora `otel` en la configuración de proyecto. |
| OpenCode | Plugin en `.opencode/plugins/delivery-workflow-phoenix/`. | Ver «OpenCode». | Subagentes como raíces dentro de la traza. |

Límites comunes:

- **Sin autenticación:** quien llegue a `127.0.0.1:6006` en el equipo ve las trazas. La licencia de Phoenix es Elastic 2.0.
- **Coste:** con `PHOENIX_ALLOW_EXTERNAL_RESOURCES=false`, Phoenix no actualiza su tabla de precios; el coste de un modelo que no esté en la tabla de la versión 23.0.0 puede salir vacío. No se ha comprobado en una ejecución real.
- **`/stop-phoenix`:** no comprueba que el PID guardado siga siendo el de `/start-phoenix`; si otro proceso reutiliza ese PID y lidera su grupo, recibe `SIGTERM` y luego `SIGKILL`.

## OpenCode

- **Carga:** `apply` copia la plantilla a `.opencode/plugins/delivery-workflow-phoenix/index.ts` (API V2 `Plugin.define`). El plugin lanza `send.mjs` con `process.env.NODE ?? "node"`, no `process.execPath`, que en OpenCode Desktop no es Node; el evento va como JSON por stdin. Los diagnósticos van a stderr con el prefijo `[delivery-workflow.phoenix]`, sin claves ni payload, y no rompen al agente.
- **Subagentes:** OpenCode no tiene eventos `SubagentStart` ni `SubagentStop`; los subagentes son sesiones hijas (`parentID`) con su nombre en `agent`. El modelo y los tokens salen solo de `session.step.ended`. `session.usage.updated` y `session.usage.recorded` no envían tokens ni coste, y el span no guarda el acumulado.
- **Encargo:** el plugin lee el bloque del texto del inbox (`item.payload.text`; `item.text` en versiones anteriores) y del `input.prompt` del tool `subagent`. El del prompt queda pendiente y lo recibe la siguiente hija con ese `parentID`; el del inbox se guarda en la sesión y lo heredan las hijas y las continuaciones que llegan solo con `sessionID`.
- **Jerarquía:** ninguna sesión emite span propio; `session.created` solo correlaciona. El span de cada subagente toma como padre el de la sesión, que Phoenix no recibe, así que los subagentes salen como raíces dentro de la traza. Se encuentran por su `trace_id` o por los metadatos del ciclo.
- **Verificar en OpenCode Desktop:** tras `apply --tool opencode` y `/reload` (con `OPENCODE_LOG_LEVEL=DEBUG`), haz una acción nueva. `detect --tool opencode` muestra en `hooks.opencode` `registered`, `loaded`, `subscribe`, `testSend` y, con Phoenix arriba, `sent`, sin secretos. `.phoenix/telemetry-queue/` queda vacía tras el siguiente envío. En `http://127.0.0.1:6006`, el proyecto `delivery-workflow` muestra la traza nueva.

## Feedback

`/report-feedback draft --expected TEXTO --happened TEXTO [--trace-id ID] [--no-open]` lee `GET /v1/projects/delivery-workflow/spans`, toma la traza indicada o la más reciente y rellena qué se esperaba, qué pasó, subagente, ronda, versión, herramienta, modelo, issue, task, huella e id de traza. Sin Phoenix, sin la variable o sin la traza, falla sin inventar el borrador. El borrador no lleva la entrada ni la salida de los spans y pasa por el enmascarado. Lista las issues abiertas parecidas con la etiqueta `feedback` y abre `issues/new` de `venturars/delivery-workflow` con `labels=feedback`, acortando el cuerpo si la URL pasa de ~8 KB; la persona decide si la publica. `ensure-label` crea la etiqueta si falta.

## Evaluación

`eval.mjs` tiene `upsert-dataset`, `add-item` (a mano o con `--trace-id`, con el lector de spans de `/report-feedback`) y `run`. Los datasets viven en `.phoenix/datasets/` y, salvo `--no-phoenix-sync`, se sincronizan con Phoenix. `run` exige `PHOENIX_JUDGE_BASE_URL` y `PHOENIX_JUDGE_MODEL` (o `--judge-base-url` y `--model`; `--ollama-host URL` usa `${URL}/v1`); sin juez sale con código 2 y nombra la variable que falta. El juez devuelve un `score` de 0 a 1 y un motivo. El experimento queda en `.phoenix/datasets/experiments/` y, con Phoenix arriba, como experimento, evaluación y anotación del span de origen.

## Retención y compliance

La política documentada es de **30 días**. El paquete no purga solo y `/start-phoenix` no fija la retención de Phoenix (`PHOENIX_DEFAULT_RETENTION_POLICY_DAYS` o por proyecto). `reset --drop-data` borra los datos de inmediato, incluido `.phoenix/phoenix.log`, y la persona responsable decide cuándo lanzarlo.

`/setup-compliance` detecta este registro con la señal `traceMonitoring`, sin activarlo, y cita este documento como fuente en la DPIA y en la ficha del sistema: ver [COMPLIANCE.md](COMPLIANCE.md#registro-local-de-trazas).
