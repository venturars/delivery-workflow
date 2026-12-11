# Rutas y convenciones por herramienta

Lee este fichero solo cuando necesites una ruta instalada, un prefijo de comando o cómo detectar la sesión activa. La carpeta de cada skill es la que contiene su `SKILL.md`.

## Sesión activa

- **`GIT_WORKFLOW_TOOL`** en el entorno o en `.env`: `opencode`, `claude`, `cursor` o `codex`. Lo usan `check-status` y `configure-models status` cuando hay varias herramientas instaladas.
- Sin variable: el script deduce la herramienta (ruta de la skill bajo `.claude/`, `.cursor/`, `.codex/`, señales del harness o una sola carpeta de agentes en el proyecto).

## Carpetas tras `apm install`

| Herramienta | Skills del paquete | Agentes |
| --- | --- | --- |
| opencode | `.agents/skills/<nombre>/` | `.opencode/agents/` |
| Cursor | `.agents/skills/<nombre>/` | `.cursor/agents/` |
| Codex | `.agents/skills/<nombre>/` | `.codex/agents/` |
| Claude Code | `.claude/skills/<nombre>/` | `.claude/agents/` |

En los comandos del flujo, **`<carpeta de esta skill>`** es el directorio que contiene el `SKILL.md` de la skill que ejecutas (el de la tabla, con el `<nombre>` de esa skill).

## Cómo invocar skills

| Herramienta | Prefijo habitual | Ejemplo |
| --- | --- | --- |
| opencode, Cursor, Claude Code | `/` | `/check-status`, `/delivery-workflow` |
| Codex | `$` | `$check-status`, `$delivery-workflow` |
| opencode 2.x (comandos del paquete) | `/` o menú de skills | igual que arriba; algunos pasos piden «usa la skill X» |

## Scripts que citan otra skill

Sustituye `<carpeta de la skill NOMBRE>` por la ruta de la fila de la tabla (misma herramienta que la sesión).

Ejemplos frecuentes:

- **issue-spec:** `node "<carpeta de la skill issue-spec>/scripts/issue-spec.mjs" …`
- **review-pr (carpeta de reportes):** `node "<carpeta de la skill review-pr>/scripts/create-report-dir.mjs" …` (misma ruta bajo `.agents/skills/` o `.claude/skills/`)

## Reglas de proyecto por herramienta

| Herramienta | Fichero de reglas / contexto |
| --- | --- |
| opencode, Cursor, Codex | `AGENTS.md` en la raíz del proyecto |
| Claude Code | `CLAUDE.md` (suele incluir `@AGENTS.md`) |

## Subagentes en segundo plano y continuar sesión

- **Segundo plano:** opencode 2.x y Cursor pueden lanzar un subagente y avisar al terminar; el orquestador cierra el turno y espera el aviso (no uses `sleep` para esperar).
- **Continuar** `concept-developer`, `concept-tester` o `repo-reader` cuando la herramienta lo permita; los revisores de PR y `code-developer` / `code-tester` van siempre en sesión nueva.
- **OpenCode — continuar con `prompt` nuevo:** herramienta `subagent` con `agent`, `sessionID` y `prompt` (no uses `subagent_type` ni `resume` de Cursor).
- **Cursor / Claude Code:** sigue la API de subagentes de tu herramienta; detalle en su documentación.

## Orden en documentación del paquete

En `apm.yml` y en la documentación de mantenimiento, opencode sigue listado primero por convención del repositorio; en tu sesión solo importa la herramienta activa.