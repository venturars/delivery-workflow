# Mapa de capas

Estas rutas son la única referencia válida para ubicar archivos. El mapa se adapta al árbol que ya hay; no reorganiza carpetas.

El repositorio es un paquete APM (skills y agentes) más la automatización de GitHub de este mismo repo. La intensidad es ligera en todas las partes: hay reglas de negocio, pero viven en los mismos scripts que el I/O; no hay capa de dominio extraída. El módulo pasa a completa si se extrae un dominio propio (R-GEN-05).

## Parte: automatización GitHub

Ruta: `.github/`. Workflows, scripts de release y de comprobación de pull requests, y la acción de avisos de Discord de este repositorio.

### Mapa de capas

| Rol | Ruta o glob | Notas |
| --- | --- | --- |
| Presentación | `.github/workflows/*.yml`, `.github/scripts/review-pull-request.mjs`, `.github/actions/discord-pr-notifications/` | Recibe eventos de GitHub, valida la forma de la PR y traduce al protocolo del check o del aviso. |
| Servicios (aplicación + dominio) | `.github/scripts/self-release.py`, `.github/scripts/release-version.sh`, `.github/scripts/release-ia.sh` | Reglas de manifiesto APM, versión y autodependencia. Ligera: sin capa de dominio propia. |
| Infraestructura | Llamadas a `git`, `gh` y a la API de Groq desde los workflows y scripts | No hay repositorios de persistencia. |
| Shared | — | No hay shared propio de esta parte. |
| Platform | `actions/checkout`, `actions/setup-node`, `actions/upload-artifact` | Acciones de GitHub fijadas a SHA. |
| Raíz de composición | `.github/workflows/*.yml` | El workflow crea el entorno y llama a los scripts. |
| Pruebas | `tests/self-release.test.mjs`, `tests/review-pull-request.test.mjs`, `tests/discord-pr-notifications/` | Junto a `tests/`, no junto al script. |

### Módulos

- Cómo se reconoce un módulo: un script o una acción con su workflow.
- API pública: la CLI de cada script (`self-release.py` por subcomandos; `review-pull-request.mjs` exporta `reviewPullRequest`) y el contrato YAML del workflow.

### Framework

| Ruta impuesta | Rol | Restricción |
| --- | --- | --- |
| `.github/workflows/*.yml` | Presentación / raíz | YAML de GitHub Actions; jobs delgados, lógica en scripts. |
| `.github/actions/*/action.yml` | Presentación | Superficie de la acción compuesta. |

### Intensidad y organización

- Intensidad:
  - automatización GitHub: ligera
- Organización: por carpeta que ya existe (`.github/workflows/`, `.github/scripts/`, `.github/actions/`), no por capa.
- Nombres de archivo: kebab-case en workflows; el script de release es `self-release.py`; el check de PR es `review-pull-request.mjs`.
- Unidades por archivo: un script por preocupación (manifiesto APM, check de PR, avisos).

### Estilo de los casos de uso

Funciones y subcomandos, no clases fábrica.

### Errores de dominio

- Cómo se entregan: código de salida distinto de 0 y mensaje en stderr, la forma que ya usan los scripts (R-ERR-05).
- Dónde vive el catálogo: no hay. Los mensajes van en el punto de fallo, en español, como el check de PR actual.
- `kind` además de VALIDATION, NOT_FOUND y CONFLICT: no aplica; no hay catálogo.
- Qué se hace fuera del dominio: el workflow falla el job; `review-pull-request.mjs` imprime un error por línea y sale 1.

### Verificación de fronteras

- Herramienta: ninguna. El repositorio no tiene `package.json` ni manifiesto Python de aplicación. Los scripts de `.github/scripts/` no se importan entre sí; las capas no viven en carpetas distintas. Una herramienta de fronteras no tendría contratos de importación que comprobar.
- Comando: no hay

## Parte: paquete APM

Ruta: `.apm/`. Skills, agentes y sus scripts, que `apm install` copia a la herramienta.

### Mapa de capas

| Rol | Ruta o glob | Notas |
| --- | --- | --- |
| Presentación | `.apm/skills/*/SKILL.md`, `.apm/skills/*/references/*.md`, `.apm/agents/*.agent.md` | Instrucciones que lee el agente. Las de `references/` las lee la skill a demanda, cuando su `SKILL.md` lo indica. |
| Servicios (aplicación + dominio) | `.apm/skills/*/scripts/*.{mjs,sh,py}` | Cada skill lanza su script. Ligera. |
| Infraestructura | Llamadas a `gh`, `git`, APIs y ficheros desde esos scripts | |
| Shared | `.apm/skills/*/assets/` | Plantillas y copias, sin negocio. |
| Platform | Node 24+, `gh`, APM | |
| Raíz de composición | `apm.yml` | Manifiesto del paquete. |
| Pruebas | `tests/*.mjs`, `tests/scripts.test.sh`, `tests/docs_rag/` | |
| Servicios (Phoenix) | `.apm/skills/setup-phoenix/scripts/setup-phoenix.mjs`, `.apm/skills/setup-phoenix/scripts/phoenix-process.mjs`, `.apm/skills/setup-phoenix/scripts/eval.mjs`, `.apm/skills/start-phoenix/scripts/start-phoenix.mjs`, `.apm/skills/stop-phoenix/scripts/stop-phoenix.mjs` | `detect` / `apply` / `reset`, arranque y parada del proceso de Phoenix (`phoenix-process.mjs` es el módulo compartido por las tres skills) y evaluación: datasets, juez configurable y experimentos en Phoenix. Ligera. |
| Servicios (telemetría) | `.apm/skills/setup-phoenix/scripts/telemetry/**/*.mjs` | Envío OTLP protobuf, enmascarado, cola local, estado de sesión, correlación (una traza por sesión del orquestador, un span por subagente) y parseo del encargo. Ligera. |
| Servicios (feedback) | `.apm/skills/report-feedback/scripts/*.mjs`, `.apm/skills/report-feedback/scripts/*.sh` | Borrador desde los spans de Phoenix, dedupe y apertura de `issues/new`. Ligera. |
| Servicios (SonarQube) | `.apm/skills/setup-sonarqube/scripts/setup-sonarqube.mjs` | `detect` / `apply` / `reset` / `analyze` / `gate`: plantillas con marca y hash, secreto `SONAR_TOKEN` en el `.env`, análisis por compose del scanner contra el servidor local y hallazgos en líneas añadidas para `review-pr` antes de los revisores IA. El script no accede al forge. Ligera. |
| Servicios (AnythingLLM) | `.apm/skills/setup-anythingllm/scripts/setup-anythingllm.mjs` | `detect` / `apply` / `sync` / `reset`: servidor local en Docker con un workspace por proyecto, carga incremental de documentación y estado de sincronización en `.git`. Ligera. |
| Servicios (comprobaciones) | `.apm/skills/delivery-workflow/scripts/checks.mjs` | Ejecuta lint, formato, fronteras y tests: lee los comandos en `## Comandos` de `AGENTS.md` y en `- Comando:` de `docs/ARCHITECTURE.md` del repositorio donde corre, con `--only`, `--timeout`, `--save-baseline FICHERO` (guarda la partida de fallos) y `--baseline FICHERO` (esos fallos pasan a `preexisting` y cuentan como `pass`), y escribe su veredicto en JSON por stdout. Ligera. |
| Shared (Phoenix) | `.apm/skills/setup-phoenix/assets/`, `.apm/skills/report-feedback/` | Matriz de capacidades, diseño de adaptadores y plugin OpenCode. La plantilla y la etiqueta de feedback viven en `.github/ISSUE_TEMPLATE/`. |
| Shared (SonarQube) | `.apm/skills/setup-sonarqube/assets/` | Plantillas de `docker-compose.sonarqube.yml` (imágenes fijadas), `sonar-project.properties` (exclusiones por defecto) y esqueleto de tests Python y Node con cobertura. Sin workflow de GitHub Actions. |
| Presentación (hook de reglas) | `rules-guard-claude/.apm/hooks/scripts/rules-guard.mjs`, `rules-guard-cursor/.apm/hooks/scripts/rules-guard-cursor.mjs`, `rules-guard-codex/.apm/hooks/scripts/rules-guard-codex.mjs`, `.apm/skills/setup-rules-guard/assets/opencode-plugin/index.ts` | `rules-guard.mjs` lee la entrada del hook `PreToolUse` de Claude Code, la normaliza, recorre las reglas y escribe el rechazo. Cada adaptador traduce la entrada de su herramienta a esa forma, llama a `evaluate` y responde en el formato de su herramienta. |
| Servicios (hook de reglas) | `rules-guard-claude/.apm/hooks/scripts/rules/*.mjs` | Una regla por fichero. Ligera. |
| Infraestructura (hook de reglas) | `rules-guard-claude/.apm/hooks/scripts/lib/git-context.mjs` | Llamadas a `git` con `timeout`. |
| Shared (hook de reglas) | `rules-guard-claude/.apm/hooks/scripts/lib/shell.mjs` | Lectura de órdenes de Bash, sin negocio ni entrada/salida. |
| Raíz de composición (hook de reglas) | `rules-guard-claude/apm.yml`, `rules-guard-cursor/apm.yml`, `rules-guard-codex/apm.yml` | Manifiesto de cada subpaquete, con `targets` igual a su única herramienta. |

### Módulos

- Cómo se reconoce un módulo: una skill (carpeta con `SKILL.md`) o un agente (`.agent.md`).
- API pública: el nombre de la skill o del agente y la CLI de su script.
- Los módulos del monitoreo local son `setup-phoenix` (`detect` / `apply` / `reset` con `--drop-data`; `eval.mjs` con `upsert-dataset` / `add-item` / `run`), `start-phoenix`, `stop-phoenix` y `report-feedback` (`draft` / `ensure-label`). `start-phoenix` y `stop-phoenix` importan `setup-phoenix/scripts/phoenix-process.mjs`. `apply` instala además un plugin TypeScript en `.opencode/plugins/delivery-workflow-phoenix/`; no es una skill. Sus reglas viven en los scripts, sin capa de dominio extraída.
- El hook de reglas tiene su fuente en el subpaquete `rules-guard-claude/` (script de Node sin dependencias, una regla por fichero en `rules/`), para Claude Code. `rules-guard-cursor/` y `rules-guard-codex/` llevan el adaptador de Cursor y el de Codex con una copia de la fuente en `.apm/hooks/scripts/`; la skill `setup-rules-guard` lleva otra en `assets/rules-guard/`. Las copias las genera `.github/scripts/sync-rules-guard.mjs` y no se editan a mano. En opencode lo instala la skill `setup-rules-guard` (`detect` / `apply` / `reset`), que copia el plugin y las reglas a `.opencode/plugins/delivery-workflow-rules-guard/`. Su API pública es la entrada y la salida del hook de cada herramienta; las reglas y qué comprueba cada herramienta están en [RULES-GUARD.md](RULES-GUARD.md).
- Las skills `setup-sandbox` y `expand-sandbox` viven en `.apm/skills/`, con script en Servicios (`detect` / `apply`; expand admite alias `diagnose` / `allow`). Escriben el sandbox preestablecido en la copia (`.claude/settings.local.json`, `.cursor/sandbox.json`, `.codex/config.toml` y `opencode.json`, este último con reglas de permiso). Ligera.

### Framework

| Ruta impuesta | Rol | Restricción |
| --- | --- | --- |
| `.apm/skills/*/SKILL.md` | Presentación | Frontmatter YAML y prosa; el script no pregunta. |
| `.apm/agents/*.agent.md` | Presentación | Frontmatter del agente. |
| `.apm/skills/setup-phoenix/assets/opencode-plugin/index.ts` | Integración | Plantilla del plugin que `apply` copia a `.opencode/plugins/delivery-workflow-phoenix/`; API V2 `Plugin.define`. |
| `apm.yml` | Manifiesto | Versión, destinos y MCP. |
| `rules-guard-claude/.apm/hooks/*.json` | Registro del hook | Formato de hooks de Claude Code. APM reescribe la ruta del script a `.claude/hooks/rules-guard-claude/scripts/` y copia la carpeta `scripts/` entera. |
| `rules-guard-cursor/.apm/hooks/*.json`, `rules-guard-codex/.apm/hooks/*.json` | Registro del hook | Formato de hooks de Cursor (`preToolUse` y `beforeReadFile`) y de Codex (`PreToolUse`). APM reescribe la ruta del script a `.cursor/hooks/<paquete>/scripts/` o `.codex/hooks/<paquete>/scripts/` y copia la carpeta `scripts/` entera. |
| `.apm/skills/setup-rules-guard/assets/opencode-plugin/index.ts` | Integración | Plantilla del plugin que `apply` copia a `.opencode/plugins/delivery-workflow-rules-guard/`; exporta `{ id, setup }`, la forma que acepta `Plugin.define` de la API V2. |

### Intensidad y organización

- Intensidad:
  - cada skill: ligera
  - `docs_rag` (dentro de `setup-docs-rag`): ligera
- Organización: por skill, con `scripts/` y `assets/` como ya está, y `references/` cuando la skill reparte sus instrucciones en ficheros que se leen a demanda.
- Nombres de archivo: kebab-case en skills; el script principal lleva el nombre de la skill.
- Unidades por archivo: un script principal por skill.

### Estilo de los casos de uso

Funciones, ES modules y `run(argv)` donde ya existe (`setup-docs-rag`, `setup-discord-notifications`, `issue-spec`, `setup-sandbox`, `expand-sandbox`).

### Errores de dominio

Igual que la automatización GitHub: código de salida y stderr. `docs_rag` usa excepciones de Python.

### Verificación de fronteras

- Herramienta: ninguna. Misma causa que la automatización GitHub.
- Comando: no hay

## Excepciones y decisiones

| Fecha | Regla | Decisión | Motivo |
| --- | --- | --- | --- |
| 2026-11-26 | R-GEN-05 | Intensidad ligera en todas las partes, anotada | El árbol son skills, workflows y scripts sueltos. Hay reglas de negocio (versión, autodependencia, salto de tag vacía) en los mismos archivos que el I/O. No se extrae dominio en esta tarea. |
| 2026-11-26 | R-EST-06 | Fronteras no comprobadas automáticamente | No hay manifiesto de dependencias ni carpetas por capa; los scripts no se importan entre sí. Instalar dependency-cruiser o import-linter no comprobaría ningún contrato. |
| 2026-11-26 | R-ERR-17 | Sin fábrica ni catálogo de errores de dominio | Los scripts entregan el fallo con la forma natural del lenguaje (salida ≠ 0 y stderr). |
