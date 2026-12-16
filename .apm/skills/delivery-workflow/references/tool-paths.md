# Rutas y convenciones por herramienta

Lee este fichero solo cuando necesites una ruta instalada, un prefijo de comando o cómo detectar la sesión activa. La carpeta de cada skill es la que contiene su `SKILL.md`.

## Sesión activa

- **`GIT_WORKFLOW_TOOL`** en el entorno o en `.env`: `opencode`, `claude`, `cursor` o `codex`. Lo usan `check-status` y `configure-models status`. Si no está definida, se detecta la herramienta activa y, si no puede decidirse, se usa `opencode`.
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
- **Qué se continúa:** `code-developer` entre rondas de código de la misma issue, si desde su última ronda no se llamó a `concept-developer`, la huella es la misma y la sesión anterior está disponible; `concept-developer`, `concept-tester` y `repo-reader` cuando la herramienta lo permita. `code-tester`, `pr-reviewer`, `pr-second-reviewer` y `pr-judge` se abren siempre en sesión nueva.
- **Cuándo se abre `code-developer` nuevo:** en la primera ronda, en otra pasada, en un chat nuevo, si cambió la huella, si desde su última ronda se llamó a `concept-developer` (pasos 2.5, 3.7 o 4.3 de «Ciclo completo») o si la sesión anterior no responde o la herramienta no permite continuarla. La huella es la de la parte de arriba de la issue: no cambia cuando `concept-developer` precisa la spec, el plan o las tasks, por eso no basta para saber si el `code-developer` leyó la spec vigente.
- **OpenCode — continuar con `prompt` nuevo:** herramienta `subagent` con `agent`, `sessionID` y `prompt` (no uses `subagent_type` ni `resume` de Cursor).
- **Claude Code:** continúa el subagente con `SendMessage` y su id o nombre en `to`, o pidiendo que continúe el trabajo anterior; el id lo devuelve la llamada `Agent`.
- **Cursor:** continúa con el `agentId` que devolvió la llamada anterior (`resume` en `Task`, o «Resume agent <agentId> …» en el chat).
- **Codex:** abre una sesión nueva en cada ronda: su documentación no documenta cómo continuar un subagente completado.

## Config de usuario del MCP

`check-status` lee la de la herramienta activa para avisar de un Context7 remoto heredado. No la modifica.

| Herramienta | Fichero |
| --- | --- |
| opencode | `~/.config/opencode/opencode.json` (con `XDG_CONFIG_HOME`, `$XDG_CONFIG_HOME/opencode/opencode.json`) |
| Claude Code | `~/.claude.json` |
| Cursor | `~/.cursor/mcp.json` |
| Codex | `~/.codex/config.toml` |

## Orden en documentación del paquete

En `apm.yml` y en la documentación de mantenimiento, opencode sigue listado primero por convención del repositorio; en tu sesión solo importa la herramienta activa.