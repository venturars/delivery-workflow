# Instalación

Instala el paquete en el proyecto donde quieras usar el flujo, no en el repositorio del paquete. Para cambiar delivery-workflow, sigue [Trabajar en este repositorio](../CONTRIBUTING.md#trabajar-en-este-repositorio).

## Preparar el equipo

Una sola vez. Necesitas git, Node 24 o superior, APM y, en GitHub, [GitHub CLI](https://cli.github.com) (`gh`).

**macOS y Linux:**

```bash
brew install gh node apm          # sin Homebrew: curl -sSL https://aka.ms/apm-unix | sh
```

**Windows:** los scripts del paquete son de `bash`. Usa WSL (recomendado para todos los agentes) o Git Bash.

- **WSL.** `wsl --install`, reinicia, clona el proyecto dentro de Ubuntu e instala:

  ```bash
  sudo apt update && sudo apt install -y gh
  curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
  source ~/.bashrc && nvm install 24
  curl -sSL https://aka.ms/apm-unix | sh
  ```

  Abre el agente desde la terminal de Ubuntu. El `.env` va en la raíz del proyecto, dentro de WSL.

- **Git Bash.** Instala [Git for Windows](https://git-scm.com/download/win). En PowerShell:

  ```powershell
  winget install --id GitHub.cli
  winget install --id OpenJS.NodeJS.LTS     # comprueba con `node -v` que es 24 o superior
  winget install --id Microsoft.APM --exact --source winget
  ```

  Abre Git Bash para los pasos siguientes.

## Instalar el paquete

Desde la raíz del proyecto. En `--target` pon tu agente: `opencode`, `claude`, `cursor`, `codex` o varios separados por comas.

```bash
apm install venturars/delivery-workflow --target opencode
```

Sin etiqueta, APM instala la rama `staging`. Para una versión publicada, añade `#` y la etiqueta de la [última release](https://github.com/venturars/delivery-workflow/releases/latest).

**opencode:** ejecuta `/configure-models` antes del flujo. Para no repetirlo tras cada `apm install` o `apm update`, usa `/setup-auto-configure-models` y después `apm lifecycle trust` ([Modelos de los agentes](MODELS.md)).

## El fichero `.env`

El token del forge va en `.env` en la raíz del proyecto. Añádelo a `.gitignore` (`echo .env >> .gitignore`). No lo subas al repositorio; el push sigue usando tus credenciales de git. [`.env.example`](../.env.example) lista las variables que lee el paquete.

## El token de GitHub

El flujo usa solo el token del `.env`, no la sesión de `gh`.

1. Crea un token **clásico** con `repo` y `read:org` en <https://github.com/settings/tokens/new?scopes=repo,read:org>.
2. Añade al `.env`:

   ```
   FORGE_TOKEN=ghp_tu_token
   ```

   Si ya tienes `GITHUB_TOKEN` y no `FORGE_TOKEN`, sigue valiendo.

## GitLab

Requisitos, token y diferencias con GitHub: [GITLAB.md](GITLAB.md).

## Actualizar y desinstalar

- **Actualizar:** `apm update` y commit de `apm.yml` y `apm.lock.yaml`. En opencode, repite el paso de opencode de arriba.
- **Desinstalar:** `apm uninstall venturars/delivery-workflow`. El `.env` es tuyo.