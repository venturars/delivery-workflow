#!/usr/bin/env bash
# Resume la rama, la rama base, el modo, el forge, el token del .env, Node, OpenCode si hay CLI, el remoto y los cambios locales.

set -euo pipefail

# --gates (repetible) añade las compuertas de constitución y documentación. Otro argumento falla antes de nada.
gates=no
for arg in "$@"; do
  case "$arg" in
    --gates) gates=yes ;;
    *)
      echo "Argumento no válido: ${arg}. Uso: check-status.sh [--gates]" >&2
      exit 2
      ;;
  esac
done

root=$(git rev-parse --show-toplevel 2>/dev/null) || {
  echo "No es un repositorio git." >&2
  exit 1
}
cd "$root"

# Rama base: GIT_WORKFLOW_BASE, staging si existe en origin, o la rama por defecto de origin.
detect_base() {
  local head candidate
  if [[ -n "${GIT_WORKFLOW_BASE:-}" ]]; then
    if [[ ! "$GIT_WORKFLOW_BASE" =~ ^[A-Za-z0-9._/-]+$ ]]; then
      echo "GIT_WORKFLOW_BASE tiene que ser el nombre de una rama." >&2
      return 1
    fi
    echo "${GIT_WORKFLOW_BASE#origin/}"
    return
  fi
  if git show-ref --verify --quiet refs/remotes/origin/staging; then
    echo "staging"
    return
  fi
  if head=$(git symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null); then
    echo "${head#origin/}"
    return
  fi
  for candidate in main master; do
    if git show-ref --verify --quiet "refs/remotes/origin/${candidate}"; then
      echo "$candidate"
      return
    fi
  done
  echo "No se pudo detectar la rama base. Defínela con GIT_WORKFLOW_BASE." >&2
  return 1
}

# Rama por defecto de origin: origin/HEAD, o main o master.
default_branch() {
  local head candidate
  if head=$(git symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null); then
    echo "${head#origin/}"
    return
  fi
  for candidate in main master; do
    if git show-ref --verify --quiet "refs/remotes/origin/${candidate}"; then
      echo "$candidate"
      return
    fi
  done
  return 1
}

# De dónde se lee el modo: origin/staging, o la rama base si staging no está en origin.
mode_ref() {
  if git show-ref --verify --quiet refs/remotes/origin/staging; then
    echo origin/staging
  elif [[ -n "${base:-}" ]] && git show-ref --verify --quiet "refs/remotes/origin/${base}"; then
    echo "origin/${base}"
  else
    return 1
  fi
}

# Modo de .delivery-workflow.yml en mode_ref: una sola línea «mode: team» o «mode: simple».
# Sin fichero, team. Se lee de origin y no de la copia local, así da igual la rama en la que se esté.
read_mode() {
  local file=.delivery-workflow.yml ref line value="" found=0
  local blank='^[[:space:]]*(#.*)?$'
  local entry='^mode:[[:space:]]+("(team|simple)"|'\''(team|simple)'\''|(team|simple))([[:space:]]+#.*)?[[:space:]]*$'
  if ! ref=$(mode_ref) || ! git cat-file -e "${ref}:${file}" 2>/dev/null; then
    echo team
    return
  fi
  # Un fichero normal: ni carpeta ni enlace simbólico.
  [[ $(git ls-tree "$ref" -- "$file") == 100* ]] || return 1
  while IFS= read -r line || [[ -n "$line" ]]; do
    line=${line%$'\r'}
    [[ "$line" =~ $blank ]] && continue
    [[ "$line" =~ $entry ]] || return 1
    value=${BASH_REMATCH[2]}${BASH_REMATCH[3]}${BASH_REMATCH[4]}
    found=$((found + 1))
  done < <(git cat-file blob "${ref}:${file}")
  [[ $found -eq 1 ]] || return 1
  echo "$value"
}

list_changes() {
  local changes=$1
  local status path rest label
  if [[ -z "$changes" ]]; then
    echo "  (ninguno)"
    return
  fi
  while IFS=$'\t' read -r status path rest; do
    case "$status" in
      M) label="modificado" ;;
      A) label="nuevo" ;;
      D) label="borrado" ;;
      T) label="tipo cambiado" ;;
      U) label="sin fusionar" ;;
      R*) label="renombrado" ;;
      C*) label="copiado" ;;
      *) label="$status" ;;
    esac
    if [[ -n "$rest" ]]; then
      echo "  ${label}  ${path} -> ${rest}"
    else
      echo "  ${label}  ${path}"
    fi
  done <<<"$changes"
}

# Fichero .env del proyecto. En un worktree, el de la copia principal.
project_env_file() {
  local file="${root}/.env" common
  if [[ -f "$file" ]]; then
    printf '%s' "$file"
    return
  fi
  common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || return 0
  if [[ "$(basename "$common")" == .git && -f "$(dirname "$common")/.env" ]]; then
    printf '%s' "$(dirname "$common")/.env"
  fi
}

# Valor de NAME en un .env. Vacío si no está. No escribe el valor.
dotenv_value() {
  local file=$1 name=$2 line value
  line=$(grep -E "^[[:space:]]*(export[[:space:]]+)?${name}[[:space:]]*=" "$file" | tail -n 1) || true
  value=${line#*=}
  value=${value%$'\r'}
  value=$(sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//' <<<"$value")
  if [[ "$value" =~ ^\"([^\"]*)\"([[:space:]]+#.*)?$ || "$value" =~ ^\'([^\']*)\'([[:space:]]+#.*)?$ ]]; then
    value=${BASH_REMATCH[1]}
  else
    value=$(sed -E 's/[[:space:]]+#.*$//' <<<"$value")
  fi
  printf '%s' "$value"
}

# Config de usuario de la herramienta activa. No se escribe.
context7_user_config() {
  case "$1" in
    opencode)
      if [[ -n "${XDG_CONFIG_HOME:-}" ]]; then
        printf '%s' "${XDG_CONFIG_HOME}/opencode/opencode.json"
      else
        printf '%s' "${HOME}/.config/opencode/opencode.json"
      fi
      ;;
    claude) printf '%s' "${HOME}/.claude.json" ;;
    cursor) printf '%s' "${HOME}/.cursor/mcp.json" ;;
    codex) printf '%s' "${HOME}/.codex/config.toml" ;;
  esac
}

# CONTEXT7_API_KEY con valor en el .env: lo dice, sin el valor.
context7_key_line() {
  local file value
  file=$(project_env_file) || true
  [[ -n "$file" ]] || return 0
  value=$(dotenv_value "$file" CONTEXT7_API_KEY)
  [[ -n "$value" ]] || return 0
  echo "Context7: CONTEXT7_API_KEY está en el .env. Cárgalo antes de abrir el editor para que el servidor local la use."
}

# Servidor remoto heredado en la config de usuario de la herramienta activa. Solo lee.
context7_remote_line() {
  local tool=$1 file rel
  [[ -n "$tool" ]] || return 0
  case "$tool" in
    opencode|claude|cursor|codex) ;;
    *) return 0 ;;
  esac
  file=$(context7_user_config "$tool") || return 0
  [[ -n "$file" && -f "$file" ]] || return 0
  grep -qF 'https://mcp.context7.com/mcp' "$file" || return 0
  if [[ "$file" == "${HOME}/"* ]]; then
    rel="~/${file#"${HOME}/"}"
  else
    rel=$file
  fi
  echo "Context7 remoto: ${rel} todavía declara https://mcp.context7.com/mcp. El proyecto usa el local que instala apm. Si quieres quitar el viejo, hazlo a mano."
}

# Constitución y documentación de dependencias. Reutiliza el detect de setup-constitution y el
# estado de setup-docs-rag. Nunca para el script: si falta Node o falla, escribe las dos líneas.
constitution_docs_lines() {
  local out="" first="" second=""
  if command -v node >/dev/null 2>&1; then
    out=$(GIT_WORKFLOW_CHECK_ROOT="$root" GIT_WORKFLOW_ACTIVE_TOOL="$active_tool" node --input-type=module -e "$(cat <<'NODE'
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.env.GIT_WORKFLOW_CHECK_ROOT ?? process.cwd();
const skillDir = process.env.GIT_WORKFLOW_SKILL_DIR ?? "";
const tool = process.env.GIT_WORKFLOW_ACTIVE_TOOL ?? "";
const constitutionScript = resolve(skillDir, "../setup-constitution/scripts/setup-constitution.mjs");
const ragScript = resolve(skillDir, "../setup-docs-rag/scripts/setup-docs-rag.mjs");
const reason = (error) => String(error?.message ?? error).replace(/\s+/g, " ").trim();

let constitutionLine;
try {
  if (!existsSync(constitutionScript)) throw new Error("falta la skill setup-constitution");
  const { detectReport } = await import(pathToFileURL(constitutionScript).href);
  const report = detectReport({ root });
  const hasConstitution = report?.files?.constitution?.state === "existe";
  const hasAgents = report?.files?.agents?.state === "existe";
  if (hasConstitution && hasAgents) constitutionLine = "Constitución: hecha";
  else {
    const reasons = [];
    if (!hasConstitution) reasons.push("falta docs/CONSTITUTION.md");
    if (!hasAgents) reasons.push(existsSync(join(root, "AGENTS.md")) ? "AGENTS.md solo tiene el bloque de Context7" : "falta AGENTS.md");
    constitutionLine = `Constitución: ausente (${reasons.join("; ")}).`;
  }
} catch (error) {
  constitutionLine = `Constitución: no se pudo comprobar (${reason(error)}).`;
}

const CONTEXT7_START = "<!-- delivery-workflow:context7 -->";
const CONTEXT7_END = "<!-- /delivery-workflow:context7 -->";

function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function context7Libs(text) {
  if (text === null) return [];
  const libs = [];
  let from = 0;
  while (true) {
    const start = text.indexOf(CONTEXT7_START, from);
    if (start === -1) break;
    const end = text.indexOf(CONTEXT7_END, start);
    if (end === -1) break;
    for (const line of text.slice(start, end).split(/\r?\n/)) {
      const match = /^\s*[-*]\s+(.+?)\s*$/.exec(line);
      if (!match) continue;
      let name = match[1].trim();
      if (name.startsWith("`") && name.endsWith("`")) name = name.slice(1, -1).trim();
      if (name) libs.push(name);
    }
    from = end + CONTEXT7_END.length;
  }
  return libs;
}

let docsLine;
try {
  if (!existsSync(ragScript)) throw new Error("falta la skill setup-docs-rag");
  const rag = await import(pathToFileURL(ragScript).href);
  const dependencies = rag.buildInventory({ root }).dependencies ?? [];
  const libs = [
    ...context7Libs(readText(join(root, "AGENTS.md"))),
    ...context7Libs(readText(join(root, "CLAUDE.md"))),
  ].map((name) => name.toLowerCase());
  const exact = new Set(libs);
  const python = new Set(libs.map((name) => name.replace(/[_.]+/g, "-")));
  const missingContext7 = [];
  for (const dep of dependencies) {
    const name = String(dep.package);
    const mapped = dep.ecosystem === "python" ? exact.has(name.toLowerCase()) || python.has(name.toLowerCase().replace(/[_.]+/g, "-")) : exact.has(name.toLowerCase());
    if (!mapped && !missingContext7.includes(name)) missingContext7.push(name);
  }

  const parts = [];
  if (missingContext7.length) parts.push(`Context7: faltan ${missingContext7.join(", ")}`);

  const registered = Boolean(tool && rag.TOOLS && Object.hasOwn(rag.TOOLS, tool) && rag.docsRagRegistered(root, tool));
  if (registered) {
    let inventory = null;
    let inventoryOk = false;
    try {
      inventory = JSON.parse(readText(join(root, ".docs-rag", "inventory.json")) ?? "");
      inventoryOk = Boolean(inventory && typeof inventory === "object" && !Array.isArray(inventory) && inventory.packages && typeof inventory.packages === "object" && !Array.isArray(inventory.packages));
    } catch {
      inventoryOk = false;
    }
    if (!inventoryOk) {
      if (dependencies.length) parts.push(`RAG: faltan ${dependencies.map((dep) => dep.package).join(", ")} (sin inventario válido)`);
    } else {
      const missingRag = [];
      const staleRag = [];
      for (const dep of dependencies) {
        const entry = inventory.packages[`${dep.ecosystem}:${dep.package}`];
        if (!entry) {
          if (!missingRag.includes(dep.package)) missingRag.push(dep.package);
          continue;
        }
        if (dep.version && String(entry.version ?? "") !== String(dep.version)) {
          staleRag.push({ package: dep.package, version: dep.version, inventory: entry.version ?? "sin versión" });
        }
      }
      const ragParts = [];
      if (missingRag.length) ragParts.push(`faltan ${missingRag.join(", ")}`);
      if (staleRag.length) ragParts.push(`desfasadas ${staleRag.map((item) => `${item.package} (proyecto ${item.version}, inventario ${item.inventory})`).join(", ")}`);
      if (ragParts.length) parts.push(`RAG: ${ragParts.join("; ")}`);
    }
  }

  docsLine = parts.length ? `Documentación: desfasada. ${parts.join(". ")}.` : "Documentación: al día.";
} catch (error) {
  docsLine = `Documentación: no se pudo comprobar (${reason(error)}).`;
}

process.stdout.write(`${constitutionLine}\n${docsLine}\n`);
NODE
)" 2>/dev/null) || out=""
  fi
  if [[ "$out" == *$'\n'* ]]; then
    first=${out%%$'\n'*}
    second=${out#*$'\n'}
    second=${second%%$'\n'*}
  else
    first=$out
  fi
  echo "${first:-Constitución: no se pudo comprobar (falta Node o falló el script).}"
  echo "${second:-Documentación: no se pudo comprobar (falta Node o falló el script).}"
}

# Hooks de git de commit-changes. Nunca para el script: si algo falla, se dice y se sigue.
hooks_line() {
  local script state=""
  script="$(dirname "${BASH_SOURCE[0]}")/../../commit-changes/scripts/install-git-hooks.sh"
  [[ -f "$script" ]] && state=$(bash "$script" --status 2>/dev/null) || state=""
  echo "Hooks de git: ${state:-no se pudo comprobar (falta la skill commit-changes)}"
}

branch=$(git symbolic-ref --quiet --short HEAD 2>/dev/null || git rev-parse --short HEAD)

echo "Repositorio: ${root}"
echo "Rama: ${branch}"

if base=$(detect_base 2>/dev/null); then
  echo "Rama base: ${base}"
else
  echo "Rama base: no detectada. Defínela con GIT_WORKFLOW_BASE."
fi

# solo_target queda con la rama de destino solo cuando el simple mode puede usarse.
solo_target=""
if ! mode=$(read_mode); then
  echo "Mode: no válido. .delivery-workflow.yml lleva una sola línea «mode: team» o «mode: simple»."
elif [[ "$mode" == team ]]; then
  # Un fichero que solo está en la copia local no cuenta: se avisa para que no se pierda en silencio.
  if [[ -e .delivery-workflow.yml || -L .delivery-workflow.yml ]] && ref=$(mode_ref) &&
    ! git cat-file -e "${ref}:.delivery-workflow.yml" 2>/dev/null; then
    echo "Mode: team. .delivery-workflow.yml está en tu copia pero no en ${ref}: haz commit en staging y súbelo."
  else
    echo "Mode: team"
  fi
else
  target=$(default_branch) || target=""
  problem=""
  if ! git show-ref --verify --quiet refs/remotes/origin/staging; then
    problem="Falta la rama staging en origin. Créala, o ejecuta git fetch si ya existe."
  elif [[ "$base" != staging ]]; then
    problem="La rama base es ${base:-desconocida} y tiene que ser staging: quita GIT_WORKFLOW_BASE."
  elif [[ -z "$target" ]]; then
    problem="No se pudo detectar la rama por defecto de origin."
  elif [[ "$target" == staging ]]; then
    problem="La rama por defecto es staging y tiene que ser otra, como main."
  fi
  if [[ -n "$problem" ]]; then
    echo "Mode: simple. ${problem}"
  else
    echo "Mode: simple"
    echo "Rama por defecto: ${target}"
    solo_target=$target
  fi
fi

gitlab="$(dirname "${BASH_SOURCE[0]}")/gitlab.mjs"
token=no
token_error=$(mktemp "${TMPDIR:-/tmp}/check-status.XXXXXX")
forge_error=$(mktemp "${TMPDIR:-/tmp}/check-status.XXXXXX")
user_error=$(mktemp "${TMPDIR:-/tmp}/check-status.XXXXXX")
trap 'rm -f "$token_error" "$forge_error" "$user_error"' EXIT

# Por qué falló gh api user. Aquí gh lleva el GITHUB_TOKEN del .env como GH_TOKEN, que gana a la sesión de gh.
# Solo «Bad credentials» es un rechazo del token. Cualquier otro error se repite tal cual: no se adivina la causa.
github_user_failure() {
  local error=$1
  if grep -qiE 'Bad credentials' "$error"; then
    echo "GitHub rechaza el token del .env (GITHUB_TOKEN, que el script pasa a gh como GH_TOKEN; no la sesión de gh). Crea otro y cámbialo."
  elif grep -qiE 'error connecting|dial tcp|proxyconnect|connection refused|no such host|could not resolve|timeout|network is unreachable|connection reset|unexpected EOF' "$error"; then
    echo "la red está bloqueada: no se pudo conectar con GitHub. Comprueba la red o el sandbox; el token del .env no se ha comprobado."
  elif [[ -s "$error" ]]; then
    echo "no se pudo comprobar la cuenta: $(sed -n 1p "$error")"
  else
    echo "no se pudo comprobar la cuenta."
  fi
}

# Sin Node: dice si el repositorio es de GitLab, por GIT_WORKFLOW_FORGE (entorno o .env) o por origin.
looks_like_gitlab() {
  local declared=${GIT_WORKFLOW_FORGE:-} top common file line
  if [[ -z "$declared" ]] && top=$(git rev-parse --show-toplevel 2>/dev/null); then
    file="${top}/.env"
    if [[ ! -f "$file" ]]; then
      common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || common=""
      file="$(dirname "$common")/.env"
    fi
    if [[ -f "$file" ]]; then
      line=$(grep -E '^[[:space:]]*(export[[:space:]]+)?GIT_WORKFLOW_FORGE[[:space:]]*=' "$file" | tail -n 1) || line=""
      declared=$(sed -E "s/^[^=]*=//; s/[[:space:]]+#.*$//; s/[\"'[:space:]]//g" <<<"$line")
    fi
  fi
  if [[ -n "$declared" ]]; then
    grep -qix 'gitlab' <<<"$declared"
    return
  fi
  # El host tiene que ser gitlab.com, no un nombre que lo contenga ni una ruta.
  git remote get-url origin 2>/dev/null | grep -qiE '^([a-z+]+://)?([^/@]*@)?(altssh\.)?gitlab\.com[:/]'
}

# El forge decide qué token y qué cuenta se comprueban. Con "ninguno" no se comprueba ninguno.
forge=github
if command -v node >/dev/null 2>&1; then
  forge_status=0
  forge=$(node "$gitlab" forge 2>"$forge_error") || forge_status=$?
  if [[ $forge_status -eq 3 ]]; then
    # Falta FORGE_TOKEN en un host propio: se dice cómo declarar GitLab y se sigue como en GitHub.
    echo "Forge: $(cat "$forge_error")"
    forge=github
  elif [[ $forge_status -ne 0 || ( "$forge" != github && "$forge" != gitlab ) ]]; then
    reason=$(cat "$forge_error")
    echo "Forge: ${reason:-no se pudo comprobar.}"
    forge=ninguno
  fi
elif looks_like_gitlab; then
  forge=gitlab
fi

# Compara X.Y.Z numéricamente (0 si got >= need).
opencode_at_least() {
  local got=$1 need=$2 i
  local -a g n
  IFS=. read -r -a g <<<"$got"
  IFS=. read -r -a n <<<"$need"
  for i in 0 1 2; do
    if (( 10#${g[i]:-0} > 10#${n[i]:-0} )); then
      return 0
    fi
    if (( 10#${g[i]:-0} < 10#${n[i]:-0} )); then
      return 1
    fi
  done
  return 0
}

if [[ "$forge" == gitlab ]]; then
  if command -v node >/dev/null 2>&1; then
    node "$gitlab" status 2>&1 || true
  else
    echo "Forge: GitLab. No se puede comprobar el token ni la cuenta sin Node."
  fi
elif [[ "$forge" == github ]]; then
  source "$(dirname "${BASH_SOURCE[0]}")/gh.sh"
  if load_github_token 2>"$token_error"; then
    token=yes
    echo "Token de GitHub: ${FORGE_TOKEN_NAME} en .env"
  else
    echo "Token de GitHub: $(cat "$token_error")"
  fi

  if ! command -v gh >/dev/null 2>&1; then
    echo "GitHub CLI: no instalado. Hace falta para la issue, la pull request, las etiquetas y la spec."
  else
    if [[ "$token" == no ]]; then
      echo "GitHub CLI: instalado, sin token"
    elif login=$(gh api user --jq .login 2>"$user_error") && [[ -n "$login" ]]; then
      echo "GitHub CLI: cuenta ${login}"
    else
      echo "GitHub CLI: $(github_user_failure "$user_error")"
    fi
    # Si gh es anterior a 2.82.1, avisa y sigue: gh pr edit falla en esas versiones.
    if gh_version_raw=$(gh version 2>/dev/null) &&
      [[ "$gh_version_raw" =~ gh\ version\ ([0-9]+)\.([0-9]+)\.([0-9]+) ]]; then
      gh_version="${BASH_REMATCH[1]}.${BASH_REMATCH[2]}.${BASH_REMATCH[3]}"
      if ! opencode_at_least "$gh_version" 2.82.1; then
        echo "gh ${gh_version}: GitHub CLI está desactualizado. Actualiza gh a 2.82.1 o superior: gh pr edit falla en versiones antiguas. Aviso no bloqueante."
      fi
    fi
  fi
fi

context7_key_line

if ! command -v node >/dev/null 2>&1; then
  echo "Node: no instalado. Hace falta Node 24 o superior."
else
  node_version=$(node -p 'process.versions.node')
  if (( ${node_version%%.*} >= 24 )); then
    echo "Node: ${node_version}"
  else
    echo "Node: ${node_version}. Hace falta Node 24 o superior."
  fi
fi

export GIT_WORKFLOW_SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
active_tool=""
detect_tool_script="$(dirname "${BASH_SOURCE[0]}")/../../configure-models/scripts/detect-active-tool.mjs"
if command -v node >/dev/null 2>&1 && [[ -f "$detect_tool_script" ]]; then
  active_tool=$(node "$detect_tool_script" --root "$root" 2>/dev/null) || active_tool=""
fi

if [[ "$active_tool" == opencode ]] && command -v opencode >/dev/null 2>&1; then
  if opencode_raw=$(opencode --version 2>/dev/null) &&
    [[ "$opencode_raw" =~ ([0-9]+)\.([0-9]+)\.([0-9]+) ]]; then
    opencode_version="${BASH_REMATCH[1]}.${BASH_REMATCH[2]}.${BASH_REMATCH[3]}"
    if opencode_at_least "$opencode_version" 2.4.3; then
      echo "OpenCode: ${opencode_version}"
    else
      echo "OpenCode: ${opencode_version}. Hace falta OpenCode 2.4.3 o superior."
    fi
  else
    echo "OpenCode: no se pudo leer la versión. Hace falta OpenCode 2.4.3 o superior."
  fi
fi

hooks_line

# Reglas del ciclo: si el hook de reglas está registrado en la herramienta activa. Nunca para el script.
rules_script="$(dirname "${BASH_SOURCE[0]}")/rules-status.mjs"
rules=""
if [[ -f "$rules_script" ]] && command -v node >/dev/null 2>&1; then
  rules=$(node "$rules_script" --root "$root" --tool "$active_tool" 2>/dev/null) || rules=""
fi
echo "Reglas: ${rules:-no se pudo comprobar (falta Node o el script rules-status.mjs)}"
if [[ "$gates" == yes ]]; then
  constitution_docs_lines
  # RAG del proyecto: solo con --gates y con .docs-rag/inventory.json en la raíz. Nunca para el script.
  if [[ -f "$root/.docs-rag/inventory.json" ]]; then
    rag_script="$(dirname "${BASH_SOURCE[0]}")/rag-status.mjs"
    if command -v node >/dev/null 2>&1 && [[ -f "$rag_script" ]]; then
      rag=$(node "$rag_script" --root "$root" 2>/dev/null) || rag=""
    else
      rag=""
    fi
    echo "RAG del proyecto: ${rag:-no se pudo comprobar (falta Node o el script rag-status.mjs)}"
  fi
fi

# Modelos de los agentes. Nunca para el script: si algo falla, se dice y se sigue.
models_script="$(dirname "${BASH_SOURCE[0]}")/../../configure-models/scripts/configure-models.mjs"
models=""
if [[ -f "$models_script" ]] && command -v node >/dev/null 2>&1; then
  if [[ -n "$active_tool" ]]; then
    models=$(node "$models_script" status --target "$active_tool" 2>/dev/null) || models=""
  else
    models=$(node "$models_script" status 2>/dev/null) || models=""
  fi
fi
echo "Modelos: ${models:-no se pudo comprobar (falta Node o la skill configure-models)}"

context7_remote_line "$active_tool"

if upstream=$(git rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null); then
  counts=$(git rev-list --left-right --count "HEAD...${upstream}")
  ahead=${counts%%[[:space:]]*}
  behind=${counts##*[[:space:]]}
  echo "Remoto: ${upstream} (${ahead} por subir, ${behind} por bajar)"
else
  echo "Remoto: esta rama no sigue a ninguna"
fi

if git rev-parse --verify HEAD >/dev/null 2>&1; then
  echo "Último commit: $(git log -1 --pretty=format:'%h %s')"
else
  echo "Último commit: todavía no hay commits"
fi

# En simple mode la pull request es la de staging a la rama por defecto, se esté en la rama que se esté.
if [[ "$forge" == gitlab ]]; then
  if command -v node >/dev/null 2>&1; then
    pr_branches=("$branch")
    if [[ -n "$solo_target" ]]; then
      pr_branches=(staging "$solo_target")
    fi
    if pr_line=$(node "$gitlab" mr status "${pr_branches[@]}" 2>"$forge_error"); then
      echo "$pr_line"
    else
      echo "Pull request: no se pudo consultar. $(cat "$forge_error")"
    fi
  fi
elif [[ "$token" == yes ]] && command -v gh >/dev/null 2>&1; then
  pr_failed=no
  if [[ -n "$solo_target" ]]; then
    none="ninguna abierta de staging a ${solo_target}"
    pr_json=$(gh pr list --head staging --base "$solo_target" --state open --json number,reviewDecision,body,isCrossRepository 2>"$forge_error") &&
      [[ -n "$pr_json" ]] || pr_failed=yes
  else
    none="ninguna abierta en esta rama"
    pr_json=$(gh pr view --json number,reviewDecision,body 2>/dev/null || true)
  fi
  if [[ "$pr_failed" == yes ]]; then
    echo "Pull request: no se pudo consultar. $(cat "$forge_error")"
  elif ! echo "$pr_json" | grep -q '"number"'; then
    echo "Pull request: ${none}"
  elif ! command -v node >/dev/null 2>&1; then
    echo "Pull request: no se pudo comprobar (falta Node)"
  else
    pr_line=$(printf '%s' "$pr_json" | node -e '
      const fs = require("fs");
      // La lista del simple mode trae también las ramas staging de otros repositorios.
      const p = [].concat(JSON.parse(fs.readFileSync(0, "utf8"))).find((item) => !item.isCrossRepository);
      if (!p) process.exit(0);
      const body = p.body || "";
      const match = body.match(/(?:closes|close|closed|fix|fixes|fixed|resolve|resolves|resolved)\s+#(\d+)/i);
      const decision = p.reviewDecision || "—";
      process.stdout.write("#" + p.number + " " + decision + (match ? " issue #" + match[1] : ""));
    ')
    echo "Pull request: ${pr_line:-$none}"
  fi
fi

echo
echo "Preparados para el commit:"
list_changes "$(git diff --cached --name-status)"

echo "Modificados y sin preparar:"
list_changes "$(git diff --name-status)"

echo "Sin seguimiento:"
untracked=$(git ls-files --others --exclude-standard)
if [[ -z "$untracked" ]]; then
  echo "  (ninguno)"
else
  while IFS= read -r path; do
    echo "  ${path}"
  done <<<"$untracked"
fi
