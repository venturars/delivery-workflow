# delivery-workflow

Paquete [APM](https://github.com/microsoft/apm) para agentes de IA. Lleva una tarea desde la idea hasta la revisión en el forge del proyecto, sin salir del chat.

Repositorio: [github.com/venturars/delivery-workflow](https://github.com/venturars/delivery-workflow). Los cambios al paquete entran por fork; ver [Contribuir desde un fork](CONTRIBUTING.md#contribuir-desde-un-fork).

## Qué hace

- Entrevista la idea, la deja como issue con rama y pull request, y escribe spec, plan y tasks en la issue.
- Implementa en rondas de código y tests (hasta nueve; cambios de hasta tres ficheros nombrados en la issue, [ciclo lite](GLOSSARY.md), o una revisión de `concept-tester` si solo cambia documentación que ningún test lee).
- Cierra con commit, push y petición de revisión; si la revisión pide cambios, repite el ciclo.
- Para en caso de dato faltante, secreto o novena ronda fallida.

**Una sesión, una issue** en team mode; en un chat nuevo, «continúa #N» retoma el estado. El [lote](GLOSSARY.md) crea varias issues con worktree cada una (solo team mode). `/review-pr` revisa una pull request cuando lo pides: [cómo funciona](docs/REVIEW-PR.md).

Vocabulario y modos: [GLOSSARY.md](GLOSSARY.md).

## Requisitos

- Proyecto con git y remoto `origin` en GitHub o [GitLab](docs/GITLAB.md).
- APM, Node 24+, y en GitHub `gh`.
- Agente: opencode 2.4.3+, Claude Code, Cursor o Codex.
- `.env` en la raíz con el token del forge ([instalación](docs/INSTALLATION.md)).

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
| Documentación de dependencias (RAG o Context7) | [docs/DEPENDENCY-DOCS.md](docs/DEPENDENCY-DOCS.md) |
| `/setup-docs-rag` | [docs/RAG-LOCAL.md](docs/RAG-LOCAL.md) |
| `/setup-context7` | [docs/CONTEXT7.md](docs/CONTEXT7.md) |
| Docker en el proyecto | [docs/DOCKER.md](docs/DOCKER.md) |
| `/setup-sandbox`, `/expand-sandbox` | [docs/SANDBOX.md](docs/SANDBOX.md) |
| `/docs-review` | Raíz del repo consumidor |
| `/setup-constitution` | [docs/PROJECT-CONSTITUTION.md](docs/PROJECT-CONSTITUTION.md) |
| `/setup-compliance` | [docs/COMPLIANCE.md](docs/COMPLIANCE.md) |
| Coste de contexto | [docs/CONTEXT-COST.md](docs/CONTEXT-COST.md) |
| `/setup-langfuse`, `/report-feedback` | [docs/LANGFUSE.md](docs/LANGFUSE.md) |
| Avisos de PR en Discord | [docs/DISCORD-PR-NOTIFICATIONS.md](docs/DISCORD-PR-NOTIFICATIONS.md) |

En opencode 2.x, reinicia tras `/setup-docs-rag` o `/setup-context7`.

## Documentación

| Documento | Para qué |
| --- | --- |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Flujo de cambios, fork y trabajo en este repositorio |
| [docs/INSTALLATION.md](docs/INSTALLATION.md) | Herramientas, paquete, `.env` y token |
| [docs/SIMPLE-MODE.md](docs/SIMPLE-MODE.md) | Trabajo en solitario en `staging` |
| [GLOSSARY.md](GLOSSARY.md) | Términos del flujo |
| [CHANGES.md](CHANGES.md) | Origen del paquete y diferencias con el original |
| [docs/MAINTENANCE.md](docs/MAINTENANCE.md) | Probar y publicar una versión |
| [docs/](docs/) | Resto de guías |

Licencia Apache 2.0: [LICENSE](LICENSE), [NOTICE](NOTICE).