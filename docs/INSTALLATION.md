# Instalación

Instala el paquete en el proyecto donde quieras usar el flujo, no en el repositorio del paquete. Para cambiar delivery-workflow, sigue [Trabajar en este repositorio](../CONTRIBUTING.md#trabajar-en-este-repositorio).

## Preparar el equipo

Una sola vez. Necesitas git, Node 24 o superior, APM y, en GitHub, [GitHub CLI](https://cli.github.com) (`gh`).

**macOS y Linux:**

```bash
brew install gh node apm          # sin Homebrew: curl -sSL https://aka.ms/apm-unix | sh
```

**Windows:** los scripts del paquete son de `bash`, así que hace falta un entorno de tipo Unix. Usa WSL (recomendado para todos los agentes) o Git Bash.

- **WSL (recomendada, vale para todos los agentes).** En PowerShell como administrador, `wsl --install`, y reinicia. Abre **Ubuntu**, clona el proyecto dentro de WSL (por ejemplo, en `~/proyectos`) e instala:

  ```bash
  sudo apt update && sudo apt install -y gh
  curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
  source ~/.bashrc && nvm install 24      # el Node de apt puede ser demasiado antiguo
  curl -sSL https://aka.ms/apm-unix | sh
  ```

  Después sigue desde [Instalar el paquete](#instalar-el-paquete) y abre tu agente desde la terminal de Ubuntu (por ejemplo, con `opencode`; con `cursor .`, Cursor abre el proyecto conectado a WSL). El `.env` va en la raíz del proyecto, dentro de WSL.

- **Git Bash (para agentes que lanzan sus comandos con él).** Instala [Git for Windows](https://git-scm.com/download/win), que trae Git Bash. Instala en PowerShell las herramientas. Después abre **Git Bash** y sigue desde [Instalar el paquete](#instalar-el-paquete).

  ```powershell
  winget install --id GitHub.cli
  winget install --id OpenJS.NodeJS.LTS     # comprueba con `node -v` que es 24 o superior
  winget install --id Microsoft.APM --exact --source winget
  ```

## Instalar el paquete

Desde la raíz del proyecto. En `--target` pon tu agente: `opencode`, `claude`, `cursor`, `codex` o varios separados por comas.

```bash
apm install venturars/delivery-workflow --target opencode
```

Sin etiqueta, APM instala la rama `staging`, que puede llevar cambios sin publicar. Para una versión publicada, añade `#` y la etiqueta de la [última release](https://github.com/venturars/delivery-workflow/releases/latest) al nombre del paquete.

**Con Claude Code, Cursor y Codex**, `apm install` registra además el [hook de reglas](RULES-GUARD.md): rechaza el force push, el merge por el modelo y la lectura del `.env`. Queda en `.claude/settings.json`, `.cursor/hooks.json` o `.codex/hooks.json`, según la herramienta. Si el proyecto tiene activa la aprobación de ejecutables de APM, el hook queda aparcado hasta que lo apruebes con `apm approve` ([Cómo funciona](RULES-GUARD.md#cómo-funciona)). Qué reglas comprueba cada herramienta está en [Por herramienta](RULES-GUARD.md#por-herramienta).

**Con opencode**, ejecuta `/configure-models` antes de usar el flujo: quita el campo `skills:` de los agentes, que un proveedor `openai-compatible` puede rechazar. Para no repetirlo tras cada `apm install` o `apm update`, usa `/setup-auto-configure-models` y después `apm lifecycle trust` ([Modelos de los agentes](MODELS.md)). APM no despliega hooks ni plugins en opencode: ejecuta `/setup-rules-guard apply` una vez, que deja el plugin del hook de reglas en `.opencode/plugins/delivery-workflow-rules-guard/`.

**El hook de reglas es obligatorio para el ciclo.** Se configura una vez por persona, máquina y herramienta. `/check-status` dice en la línea `Reglas:` si falta, y `/delivery-workflow` no crea la issue ni lanza un subagente hasta que esté. La línea trae la orden que lo arregla: `apm install --target <herramienta>`, `apm approve` si APM lo aparcó, o `/setup-rules-guard apply` en opencode ([Obligatorio para el ciclo](RULES-GUARD.md#obligatorio-para-el-ciclo)). En Codex, el proyecto además tiene que ser de confianza, porque Codex solo ejecuta los hooks de un proyecto de confianza, y `check-status` no lo comprueba.

## El fichero `.env`

El token de tu forge va en el fichero `.env`, en la raíz del proyecto. Añádelo a `.gitignore` (`echo .env >> .gitignore`): sin eso, el flujo no usa el token. El `.env` se queda en tu equipo: no lo subas al repositorio. El push sigue usando tus credenciales de git. Los scripts no piden contraseña ni la frase de la clave SSH: guarda la credencial o carga la clave en `ssh-agent` antes de empezar. Si falta, git falla en vez de quedarse esperando. [`.env.example`](../.env.example) trae todas las variables que el paquete lee de ese fichero.

## El token de GitHub

Los agentes usan el token del `.env` para todo lo que hacen en GitHub (issues, pull requests, etiquetas, revisiones). La sesión de `gh` y las variables de tu terminal no entran en el flujo, así que no hace falta abrir tu herramienta desde la terminal: basta con que encuentre `gh` y `node`, y `/check-status` lo comprueba.

1. Crea un token **clásico** con los permisos `repo` y `read:org` en <https://github.com/settings/tokens/new?scopes=repo,read:org>. Sin `read:org`, GitHub CLI no deja editar una pull request, y eso incluye enlazarla con su issue, ni leer sus revisores. Que sea de tu cuenta: todo lo que haga el flujo aparecerá a tu nombre. Los tokens *fine-grained* no sirven en repositorios personales de otra persona.
2. Añade al `.env` esta línea, con tu token:

   ```
   FORGE_TOKEN=ghp_tu_token
   ```

   Un `.env` con `GITHUB_TOKEN` sigue valiendo si no tiene `FORGE_TOKEN`.

## GitLab

Para usar el flujo con GitLab, sigue [GITLAB.md](GITLAB.md): requisitos, token y diferencias con GitHub.

## Actualizar y desinstalar

- **Actualizar:** `apm update` y haz commit de `apm.yml` y `apm.lock.yaml`. En opencode, repite además el paso de [Instalar el paquete](#instalar-el-paquete) y lanza `/setup-rules-guard`: dice si la copia de las reglas está al día y la actualiza.
- **Desinstalar:** `apm uninstall venturars/delivery-workflow`. El `.env` es tuyo: bórralo o déjalo.