#!/usr/bin/env bash
# Instala cuatro hooks de git en la carpeta de hooks común del repositorio, así valen también en los worktrees:
#   commit-msg  comprueba el mensaje con check-commit.sh, el mismo de commit-changes.
#   pre-commit  rechaza cualquier fichero preparado que se llame .env, en cualquier carpeta.
#   post-commit, post-merge  reindexan en segundo plano la documentación del proyecto con setup-docs-rag.mjs.
# Los hooks llaman a los scripts de las skills instaladas, no a copias, y los marca la línea 2 de cada uno.
# No pisa nada: con core.hooksPath, o con un hook propio, no escribe y dice qué línea añadir.
# Es idempotente: lanzarlo otra vez no cambia nada. Un hook del paquete que ya no coincide con el actual se reescribe.
#
# Uso:
#   install-git-hooks.sh                     instala los hooks que faltan
#   install-git-hooks.sh --status            escribe instalados, faltan, desactualizados u otro gestor
#   install-git-hooks.sh --run HOOK [ARG...] ejecuta el hook del paquete (commit-msg, pre-commit, post-commit o post-merge); es la línea de encadenado
#
# Códigos de salida:
#   0  instalado, ya estaba instalado o no se escribió nada por un motivo que el script explica
#   1  no es un repositorio git, no se puede escribir en la carpeta de hooks o el uso es incorrecto
#   Con --run, el del hook: 0 deja pasar el commit y 1 lo rechaza.

set -euo pipefail

marker='# delivery-workflow: git hook'
hooks=(commit-msg pre-commit post-commit post-merge)

# Cuerpo de cada hook: shell POSIX, sin dependencias salvo bash para check-commit.sh.
hook_body() {
  case "$1" in
    commit-msg)
      cat <<'HOOK'
#!/bin/sh
# delivery-workflow: git hook
# Comprueba el mensaje con commit-changes/scripts/check-commit.sh de la skill instalada.
# Los merges no se comprueban, como en la CI. fixup! y squash! tampoco: se aplastan antes de la pull request.
file=$1
[ -n "$file" ] && [ -f "$file" ] || exit 0

first=$(sed -e '/^#/d' -e '/^[[:space:]]*$/d' "$file" | sed -n 1p)
case "$first" in
  "fixup!"* | "squash!"*) exit 0 ;;
esac
git rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1 && exit 0

message=$(sed -e '/^# -* >8 -*$/,$d' -e '/^#/d' "$file")
[ -n "$message" ] || exit 0

# La skill está en .claude/skills (Claude Code) o en .agents/skills (opencode, Cursor, Codex):
# primero en la raíz del worktree y después en la copia principal.
root=$(git rev-parse --show-toplevel 2>/dev/null) || root=$(pwd)
main=
common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || common=
[ "$(basename "$common")" = .git ] && main=$(dirname "$common")
script=
for base in "$root" "$main"; do
  [ -n "$base" ] || continue
  for dir in .claude/skills .agents/skills; do
    if [ -f "$base/$dir/commit-changes/scripts/check-commit.sh" ]; then
      script="$base/$dir/commit-changes/scripts/check-commit.sh"
      break 2
    fi
  done
done
if [ -z "$script" ]; then
  echo "delivery-workflow: no encuentro commit-changes/scripts/check-commit.sh. El mensaje no se ha comprobado." >&2
  exit 0
fi

exec bash "$script" "$message"
HOOK
      ;;
    pre-commit)
      cat <<'HOOK'
#!/bin/sh
# delivery-workflow: git hook
# Rechaza cualquier fichero preparado que se llame .env, en cualquier carpeta.
# .env.example y parecidos pasan. Escribe la ruta, nunca el contenido.
found=$(git diff --cached --name-only -z --diff-filter=ACMR | tr '\0' '\n' |
  awk '{ n = split($0, part, "/"); if (part[n] == ".env") print }')
if [ -n "$found" ]; then
  echo "El commit no se crea: hay un .env preparado, y el .env lleva secretos." >&2
  echo "$found" | sed 's/^/  /' >&2
  echo "Quítalo del commit con: git restore --staged <ruta>" >&2
  exit 1
fi
HOOK
      ;;
    post-commit|post-merge)
      trigger=${1#post-}
      cat <<HOOK
#!/bin/sh
# delivery-workflow: git hook
# Mantiene en segundo plano la documentación del proyecto tras un ${trigger}:
#   - reindexa el RAG local con setup-docs-rag.mjs si hay paquete del proyecto indexado;
#   - sincroniza AnythingLLM con setup-anythingllm.mjs si hay estado, estamos en la rama base y existe la skill.
# Nunca bloquea: sale con 0 en cuanto lanza los procesos, y también si no hay nada que hacer.
root=\$(git rev-parse --show-toplevel 2>/dev/null) || root=\$(pwd)
common=\$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || common=
[ -n "\$common" ] || common="\$root/.git"
# La skill está en .claude/skills (Claude Code) o en .agents/skills (opencode, Cursor, Codex):
# primero en la raíz del worktree y después en la copia principal.
main=
[ "\$(basename "\$common")" = .git ] && main=\$(dirname "\$common")

# docs-rag: sin un paquete del ecosistema «project» indexado (sin RAG, o montado con --no-project), no se lanza node.
inv=\$root/.docs-rag/inventory.json
if [ -f "\$inv" ] && awk '
  /"ecosystem"[[:space:]]*:[[:space:]]*"project"/ { seen = 1 }
  seen && /^ *} *\$/ { seen = 0 }
  seen && /"status"[[:space:]]*:[[:space:]]*"indexed"/ { ok = 1; exit }
  END { if (!ok) exit 1 }
' "\$inv" 2>/dev/null; then
  script=
  for base_dir in "\$root" "\$main"; do
    [ -n "\$base_dir" ] || continue
    for dir in .claude/skills .agents/skills; do
      if [ -f "\$base_dir/\$dir/setup-docs-rag/scripts/setup-docs-rag.mjs" ]; then
        script="\$base_dir/\$dir/setup-docs-rag/scripts/setup-docs-rag.mjs"
        break 2
      fi
    done
  done
  if [ -n "\$script" ]; then
    # Segundo plano: sin heredar la terminal del ${trigger}, la entrada cerrada y las salidas descartadas: reindex escribe su línea en el log.
    nohup node "\$script" reindex --trigger ${trigger} </dev/null >/dev/null 2>&1 &
  fi
fi

# AnythingLLM: sin estado de sincronización en .git, no se lanza node para este servicio.
state="\$common/anythingllm-sync.state"
if [ -f "\$state" ]; then
  # Rama base con la misma precedencia que detect_base de check-status.sh; solo en ella se sincroniza.
  base_branch=
  if [ -n "\${GIT_WORKFLOW_BASE:-}" ]; then
    if printf '%s\n' "\$GIT_WORKFLOW_BASE" | grep -Eq '^[A-Za-z0-9._/-]+\$'; then
      base_branch=\${GIT_WORKFLOW_BASE#origin/}
    fi
  elif git show-ref --verify --quiet refs/remotes/origin/staging; then
    base_branch=staging
  elif head=\$(git symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null); then
    base_branch=\${head#origin/}
  else
    for candidate in main master; do
      if git show-ref --verify --quiet "refs/remotes/origin/\${candidate}"; then
        base_branch=\$candidate
        break
      fi
    done
  fi
  current_branch=\$(git symbolic-ref --quiet --short HEAD 2>/dev/null) || current_branch=
  if [ -n "\$base_branch" ] && [ -n "\$current_branch" ] && [ "\$current_branch" = "\$base_branch" ]; then
    script=
    for base_dir in "\$root" "\$main"; do
      [ -n "\$base_dir" ] || continue
      for dir in .claude/skills .agents/skills; do
        if [ -f "\$base_dir/\$dir/setup-anythingllm/scripts/setup-anythingllm.mjs" ]; then
          script="\$base_dir/\$dir/setup-anythingllm/scripts/setup-anythingllm.mjs"
          break 2
        fi
      done
    done
    if [ -n "\$script" ]; then
      # Segundo plano: sync escribe su línea en el log y sale con 0 también si AnythingLLM no responde.
      nohup node "\$script" sync --trigger ${trigger} </dev/null >/dev/null 2>&1 &
    fi
  fi
fi
exit 0
HOOK
      ;;
  esac
}

valid_hook() {
  local name
  for name in "${hooks[@]}"; do
    [[ "$1" == "$name" ]] && return 0
  done
  return 1
}

if [[ "${1:-}" == --run ]]; then
  if [[ $# -lt 2 ]] || ! valid_hook "$2"; then
    echo "Uso: install-git-hooks.sh --run commit-msg|pre-commit|post-commit|post-merge [ARGUMENTO...]" >&2
    exit 1
  fi
  name=$2
  shift 2
  exec sh -c "$(hook_body "$name")" "$name" "$@"
fi

mode=install
case "${1:-}" in
  "") ;;
  --status) mode=status ;;
  *)
    echo "Uso: install-git-hooks.sh [--status | --run HOOK [ARGUMENTO...]]" >&2
    exit 1
    ;;
esac

root=$(git rev-parse --show-toplevel 2>/dev/null) || {
  echo "No es un repositorio git." >&2
  exit 1
}
common=$(git rev-parse --path-format=absolute --git-common-dir)
cd "$root"

# core.hooksPath, ya expandido; relativa, vale desde la raíz del worktree.
custom=$(git config --type=path --get core.hooksPath 2>/dev/null || true)
if [[ -n "$custom" ]]; then
  [[ "$custom" == /* ]] || custom="${root}/${custom}"
  dir=$custom
else
  dir="${common}/hooks"
fi

# own: es el del paquete. outdated: del paquete, pero distinto del actual. chained: un hook ajeno ya llama al del paquete. foreign: otro hook. missing: no hay.
hook_state() {
  local file="${dir}/$1"
  if [[ ! -f "$file" ]]; then
    echo missing
  elif [[ "$(sed -n 2p "$file")" == "$marker" ]]; then
    [[ -x "$file" && "$(cat "$file")" == "$(hook_body "$1")" ]] && echo own || echo outdated
  elif grep -qF "$marker" "$file"; then
    echo chained
  else
    echo foreign
  fi
}

if [[ "$mode" == status ]]; then
  missing=no
  foreign=no
  outdated=no
  for name in "${hooks[@]}"; do
    case "$(hook_state "$name")" in
      missing) missing=yes ;;
      foreign) foreign=yes ;;
      outdated) outdated=yes ;;
    esac
  done
  if [[ -n "$custom" ]]; then
    [[ "$missing" == no && "$foreign" == no ]] && echo instalados || echo "otro gestor"
  elif [[ "$missing" == yes ]]; then
    echo faltan
  elif [[ "$outdated" == yes ]]; then
    echo desactualizados
  elif [[ "$foreign" == yes ]]; then
    echo "otro gestor"
  else
    echo instalados
  fi
  exit 0
fi

# La línea que encadena el hook del paquete en uno ajeno. Lleva la ruta absoluta de este script: el hook
# ajeno corre también en otros worktrees, que quizá no tienen la skill en la misma ruta relativa.
# post-merge pasa el argumento de git que dice si fue un squash, como commit-msg pasa el fichero del
# mensaje; pre-commit y post-commit pasan todo lo que git les dé. Si el script ya no está, avisa por
# stderr y deja pasar el commit.
self=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")
chain_line() {
  local args='"$@"'
  [[ "$1" == commit-msg || "$1" == post-merge ]] && args='"$1"'
  printf 'if [ -f "%s" ]; then bash "%s" --run %s %s || exit $?; else echo "delivery-workflow: no encuentro %s. El hook %s no se ha comprobado." >&2; fi %s' \
    "$self" "$self" "$1" "$args" "$self" "$1" "$marker"
}

if [[ -n "$custom" ]]; then
  echo "core.hooksPath apunta a ${custom}: no escribo ningún hook. Si lo gestiona otra herramienta, añade estas líneas a su commit-msg, pre-commit, post-commit y post-merge:"
  for name in "${hooks[@]}"; do
    echo "  ${name}: $(chain_line "$name")"
  done
  exit 0
fi

mkdir -p "$dir" || {
  echo "No se pudo crear ${dir}." >&2
  exit 1
}

for name in "${hooks[@]}"; do
  file="${dir}/${name}"
  state=$(hook_state "$name")
  case "$state" in
    chained)
      echo "${name}: ya llama al del paquete; no cambia."
      continue
      ;;
    foreign)
      echo "${name}: ya existe un hook que no es del paquete y no lo toco. Añade esta línea al final de ${file}:"
      echo "  $(chain_line "$name")"
      continue
      ;;
  esac
  body=$(hook_body "$name")
  if [[ -f "$file" && "$(cat "$file")" == "$body" && -x "$file" ]]; then
    echo "${name}: ya instalado."
    continue
  fi
  tmp=$(mktemp "${dir}/${name}.XXXXXX") || {
    echo "No se puede escribir en ${dir}." >&2
    exit 1
  }
  printf '%s\n' "$body" >"$tmp"
  chmod 755 "$tmp"
  mv "$tmp" "$file"
  if [[ "$state" == outdated ]]; then
    echo "${name}: actualizado en ${file}."
  else
    echo "${name}: instalado en ${file}."
  fi
done
