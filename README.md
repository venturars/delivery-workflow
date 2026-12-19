# delivery-workflow

Paquete [APM](https://github.com/microsoft/apm) para agentes de IA. Lleva una tarea desde la idea hasta la revisión en el forge del proyecto, sin salir del chat.

## Qué hace

- Entrevista la idea, la deja como issue con rama y pull request, y escribe spec, plan y tasks en la issue.
- Implementa en rondas de código y tests (hasta siete); cada ronda y cada cierre dejan un comentario en la issue, y cada agente del ciclo deja ahí su reporte, que el comentario de la ronda enlaza. Los cambios de hasta tres ficheros nombrados en la issue que no cambian el contrato ni el comportamiento de algo que otros usan van por el [ciclo lite](GLOSSARY.md), o una revisión de `concept-tester` si solo cambia documentación que ningún test lee.
- Cierra con commit, push y petición de revisión; si la revisión pide cambios, repite el ciclo (un cambio pedido de hasta tres ficheros con las mismas condiciones va por el ciclo lite).
- Para en caso de dato faltante, secreto o séptima ronda fallida.

**Una sesión, una issue** en team mode; en un chat nuevo, «continúa #N» retoma el estado. El [lote](GLOSSARY.md) crea varias issues con worktree cada una (solo team mode). `/review-pr` revisa una pull request cuando lo pides: [cómo funciona](docs/REVIEW-PR.md).

Vocabulario y modos: [GLOSSARY.md](GLOSSARY.md).

## Requisitos

- Proyecto con git y remoto `origin` en GitHub o [GitLab](docs/GITLAB.md), en el que puedas escribir.
- APM y Node 24 o superior. En GitHub, además, [GitHub CLI](https://cli.github.com) (`gh`), que no necesita sesión.
- Agente: opencode 2.4.3 o superior, Claude Code, Cursor o Codex.
- `.env` en la raíz con el token del forge ([instalación](docs/INSTALLATION.md)). Sin eso, el flujo no arranca.
- [Hook de reglas](docs/RULES-GUARD.md) activo en tu agente (sin force push, sin `.env`, sin merge por el modelo). Se configura una vez por persona, máquina y herramienta: con `apm install` en Claude Code, Cursor y Codex, y con `/setup-rules-guard apply` en opencode. `/check-status` dice en `Reglas:` si falta, y el orquestador no arranca el ciclo hasta que esté. En Codex, el proyecto además tiene que ser de confianza, y eso no se comprueba.

## Inicio rápido

1. Prepara herramientas e instala el paquete: [docs/INSTALLATION.md](docs/INSTALLATION.md).
2. Team mode es el predeterminado. Trabajo en solitario: [simple mode](docs/SIMPLE-MODE.md) antes de la primera tarea.

## Uso

Llama al orquestador con `/delivery-workflow` (Codex: `$delivery-workflow`). En opencode, cada skill es también un comando (`/check-status`, etc.).

| Pide | Qué pasa |
| --- | --- |
| «Ayúdame a pensar…» | Entrevista y resumen. |
| «Crea la issue y hazla: …» | Flujo completo. |
| «Crea las issues de este plan: `docs/plan.md`» | Issues y worktrees (team mode). |
| «continúa #42» | Retoma la issue. |
| «Crea la issue, solo git: …» | Hasta la pull request en draft. |
| «Guarda `src/x.js` con feat: …» | Commit y push. |
| «Que la revisen Ana y Luis» | Revisores y pull request fuera de draft. |
| «La PR pide cambios» | Nuevo ciclo desde un comentario en la issue. |

Tipos de tarea y ramas: [GLOSSARY.md](GLOSSARY.md). Permisos del agente: [docs/PERMISSIONS.md](docs/PERMISSIONS.md).

## Configuración opcional

Tras instalar, mejora el resultado:

| Comando / tema | Documentación |
| --- | --- |
| `/configure-models`, `/setup-auto-configure-models` | [docs/MODELS.md](docs/MODELS.md) |
| Documentación de dependencias (Context7 con `apm install`; RAG opcional) | [docs/DEPENDENCY-DOCS.md](docs/DEPENDENCY-DOCS.md), [docs/CONTEXT7.md](docs/CONTEXT7.md) |
| `/setup-docs-rag` | [docs/RAG-LOCAL.md](docs/RAG-LOCAL.md) |
| Hooks de git (mensaje del commit y `.env`) | [docs/GIT-HOOKS.md](docs/GIT-HOOKS.md) |
| Docker en el proyecto | [docs/DOCKER.md](docs/DOCKER.md) |
| `/setup-sandbox`, `/expand-sandbox` | [docs/SANDBOX.md](docs/SANDBOX.md) |
| `/docs-review` | Raíz del repo consumidor |
| `/setup-constitution` | [docs/PROJECT-CONSTITUTION.md](docs/PROJECT-CONSTITUTION.md) |
| `/setup-compliance` | [docs/COMPLIANCE.md](docs/COMPLIANCE.md) |
| Coste de contexto | [docs/CONTEXT-COST.md](docs/CONTEXT-COST.md) |
| `/setup-phoenix`, `/start-phoenix`, `/stop-phoenix`, `/report-feedback` | [docs/PHOENIX.md](docs/PHOENIX.md) |
| Avisos de PR en Discord | [docs/DISCORD-PR-NOTIFICATIONS.md](docs/DISCORD-PR-NOTIFICATIONS.md) |
| `/repo-map` (mapa del repo; ficha de un cambio o una PR) | `.repo-map/` en el repo consumidor |
| `/setup-sonarqube` (SonarQube local, opt-in) | Detalle en la skill: [`.apm/skills/setup-sonarqube/SKILL.md`](.apm/skills/setup-sonarqube/SKILL.md) |
| `/setup-anythingllm` (AnythingLLM local, opt-in) | [docs/ANYTHINGLLM.md](docs/ANYTHINGLLM.md) |

En opencode 2.x, reinicia opencode después de `apm install` o de `/setup-docs-rag` para que cargue los MCP nuevos.

## Documentación

| Documento | Para qué |
| --- | --- |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Cómo proponer cambios y trabajar en este repositorio |
| [docs/INSTALLATION.md](docs/INSTALLATION.md) | Herramientas, paquete, `.env` y token |
| [docs/SIMPLE-MODE.md](docs/SIMPLE-MODE.md) | Trabajo en solitario en `staging` |
| [GLOSSARY.md](GLOSSARY.md) | Términos del flujo |
| [CHANGES.md](CHANGES.md) | Origen del paquete y diferencias con el original |
| [docs/MAINTENANCE.md](docs/MAINTENANCE.md) | Probar y publicar una versión |
| [docs/](docs/) | Resto de guías |

Licencia Apache 2.0: [LICENSE](LICENSE), [NOTICE](NOTICE).
