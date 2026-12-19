# Permisos

Según el agente y su configuración, la primera vez que el flujo lanza `bash`, `node`, `git` o `gh` te pide permiso.

La skill opcional `repo-map` es la excepción: sus scripts son Python y se lanzan con `uv run` (o `python3`), así que pide permiso aparte. Si la usas, permite también `uv *` (y `python3 *` si no tienes `uv`).

## opencode

opencode 1.19.6, con su configuración por defecto, ejecuta los comandos sin preguntar. El paquete no trae sandbox de sistema para opencode: `/setup-sandbox` añade reglas `shell` en `permissions` (V2): por defecto pide confirmación; permite sin confirmación estos comandos: `node *`, `bash *`, `gh *`, `npm *`, `mktemp *`, `apm install`, `apm approve` y `opencode models`, y estas formas de git: `git status`, `git diff`, `git add`, `git commit`, `git fetch`, `git pull`, `git checkout`, `git branch`, `git merge`, `git rev-parse`, `git log`, `git show`, `git show-ref`, `git symbolic-ref`, `git cat-file`, `git remote`, `git read-tree`, `git switch`, `git worktree` y `git -C`. Pide confirmación aparte en `rm *`, `git push`, `git reset --hard` y `git clean`, y en sus formas con `git -C <ruta>` (`push`, `reset --hard` y `clean`, con o sin argumentos después). En un `opencode.json` existente, el bloque del preset se coloca delante de tus reglas. Gana la última regla que coincide: puedes añadir reglas al final de `opencode.json` para permitirlos sin preguntar. Riesgos que la lista acepta: `git remote *` y `git worktree *` permiten sus subcomandos sin confirmación, incluidos los que cambian remotos o borran worktrees; y el comando `git -C <ruta> -c clave=valor push` (con opciones de git antes del subcomando) también pide confirmación, porque coincide con la regla `git -C * push`. La lista no se amplía con patrones de opciones. Úsalo solo en proyectos en los que confíes. Ver [SANDBOX.md](SANDBOX.md).

## Claude Code

En Claude Code puedes aprobarlos de una vez en `.claude/settings.local.json`, solo en proyectos en los que confíes:

```json
{ "permissions": { "allow": ["Bash(bash:*)", "Bash(node:*)", "Bash(git:*)", "Bash(gh:*)"] } }
```

## Cursor

En Cursor, la revisión automática puede pedirte aprobar en cada ronda los comentarios, las marcas de tasks y los pushes. Para que los scripts de las skills corran sin preguntar, añade `terminalAllowlist` a `~/.cursor/permissions.json` ([referencia de `permissions.json`](https://cursor.com/docs/reference/permissions)), solo si en ese equipo abres proyectos en los que confíes:

```json
{
  "terminalAllowlist": [
    "node:.agents/skills/*/scripts/*.mjs*",
    "node:\".agents/skills/*/scripts/*.mjs\"*",
    "bash:.agents/skills/*/scripts/*.sh*",
    "bash:\".agents/skills/*/scripts/*.sh\"*"
  ]
}
```

El paquete no crea ni cambia ese fichero. Antes de usarlo:

- **Alcance:** la lista vale para todos los proyectos que abras: en cualquiera de ellos, un script en esas rutas corre sin preguntar.
- **Sin sandbox:** los comandos permitidos corren fuera del sandbox ([modos de ejecución](https://cursor.com/docs/agent/security/run-modes)), y Cursor no presenta la lista como una barrera de seguridad. `*` abarca cualquier texto. Los patrones incluyen `gh.sh`, que ejecuta cualquier orden de `gh` con tu token.
- **Ajustes de Cursor:** `terminalAllowlist` sustituye a la lista de comandos permitidos de los ajustes. Copia al fichero las entradas que quieras conservar. Si tu equipo administra el modo de ejecución, manda su configuración.
- **Lo que sigue preguntando:** un comando con la ruta absoluta del script, un commit con un mensaje de varias líneas o un script encadenado con comandos que no están en la lista.
- **Fichero del proyecto:** la documentación de Cursor admite también `.cursor/permissions.json`, pero Cursor 3.27.22 solo toma de él las instrucciones de `autoRun`, no la lista.

Los patrones valen para el agente del editor, no para la CLI de Cursor. Se han contrastado con el código de Cursor 3.27.22, sin probarlos en una sesión.
