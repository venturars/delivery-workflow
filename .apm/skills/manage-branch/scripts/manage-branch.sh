#!/usr/bin/env bash
# Crea número-tipo-descripcion desde la rama base o desde la base indicada.
# Con --worktree, la crea en un worktree aparte (por defecto ../<repositorio>-<N>, o la ruta de
# --worktree=RUTA) y le copia lo que apm install dejó en la copia principal y git ignora.

set -euo pipefail

root=$(git rev-parse --show-toplevel 2>/dev/null) || {
  echo "No es un repositorio git." >&2
  exit 1
}
cd "$root"

export GIT_TERMINAL_PROMPT=0
if [[ -z "${GIT_SSH_COMMAND:-}" && -z "${GIT_SSH:-}" ]] && ! git config core.sshCommand >/dev/null; then
  export GIT_SSH_COMMAND="ssh -o BatchMode=yes"
fi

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

# La rama o la referencia de la que sale la rama de trabajo.
start_point() {
  if git show-ref --verify --quiet "refs/remotes/origin/${base}"; then
    echo "origin/${base}"
  elif git show-ref --verify --quiet "refs/remotes/${base}"; then
    echo "$base"
  elif git show-ref --verify --quiet "refs/heads/${base}"; then
    echo "$base"
  else
    echo "No existe la rama base ${base}." >&2
    return 1
  fi
}

# Agentes y skills que apm install deja sin seguimiento. Los worktrees de las herramientas no se copian.
AGENT_PATHS=(.claude .agents .opencode .cursor .codex opencode.json)

# El comando que instala las dependencias según el lockfile de la raíz, o vacío.
install_command() {
  local dir=$1
  if [[ -f "${dir}/package-lock.json" ]]; then echo "npm ci"
  elif [[ -f "${dir}/pnpm-lock.yaml" ]]; then echo "pnpm install --frozen-lockfile"
  elif [[ -f "${dir}/yarn.lock" ]]; then echo "yarn install --frozen-lockfile"
  elif [[ -f "${dir}/bun.lock" || -f "${dir}/bun.lockb" ]]; then echo "bun install --frozen-lockfile"
  elif [[ -f "${dir}/uv.lock" ]]; then echo "uv sync"
  elif [[ -f "${dir}/poetry.lock" ]]; then echo "poetry install"
  fi
}

# Ruta del worktree que tiene abierta la rama, o vacío si ninguno la tiene.
worktree_of() {
  local want="refs/heads/$1" path="" line
  while IFS= read -r line; do
    case "$line" in
      "worktree "*) path=${line#worktree } ;;
      "branch ${want}")
        echo "$path"
        return
        ;;
    esac
  done < <(git worktree list --porcelain)
}

create_worktree() {
  local dir existing start entry copied=() groups install
  if [[ "$worktree" == default ]]; then
    dir="$(dirname "$root")/$(basename "$root")-${number}"
  else
    dir=$worktree
  fi

  existing=$(worktree_of "$branch")
  if [[ -n "$existing" ]]; then
    echo "La rama ${branch} ya estaba en el worktree ${existing}."
    echo "Worktree: ${existing}"
    return
  fi
  if [[ -e "$dir" ]]; then
    echo "${dir} ya existe y no es el worktree de ${branch}." >&2
    exit 1
  fi

  if git show-ref --verify --quiet "refs/heads/${branch}"; then
    git worktree add --quiet -- "$dir" "$branch"
    echo "Worktree ${dir} creado en la rama ${branch}, que ya existía."
  elif git show-ref --verify --quiet "refs/remotes/origin/${branch}"; then
    git worktree add --quiet --track -b "$branch" -- "$dir" "origin/${branch}"
    echo "Worktree ${dir} creado en la rama ${branch}, que ya estaba en origin."
  else
    start=$(start_point)
    git worktree add --quiet --no-track -b "$branch" -- "$dir" "$start"
    echo "Worktree ${dir} creado en la rama ${branch} desde ${start}."
  fi
  dir=$(cd -- "$dir" && pwd -P)

  # Una entrada que acaba en / es un repositorio anidado, como los worktrees de Claude Code: no se copia.
  while IFS= read -r -d '' entry; do
    [[ "$entry" == */ || "$entry" == */worktrees/* ]] && continue
    copied+=("$entry")
  done < <(git ls-files -z --others --ignored --exclude-standard -- "${AGENT_PATHS[@]}")
  if (( ${#copied[@]} )); then
    printf '%s\0' "${copied[@]}" | tar --null -T - -cf - | tar -xf - -C "$dir"
    groups=$(printf '%s\n' "${copied[@]}" | awk -F/ 'NF > 2 { print $1 "/" $2; next } { print }' | sort -u | tr '\n' ' ')
    echo "Copiados de la copia principal: ${groups% }"
  else
    echo "Copiados de la copia principal: ninguno (no hay agentes ni skills sin seguimiento)."
  fi

  if [[ -f "${root}/.env" && ! -e "${dir}/.env" ]]; then
    ln -s "${root}/.env" "${dir}/.env"
    echo ".env: enlazado al de la copia principal."
  fi

  install=$(install_command "$dir")
  if [[ -n "$install" ]]; then
    echo "Dependencias: ${install}"
  fi
  echo "Worktree: ${dir}"
}

worktree=""
args=()
for arg in "$@"; do
  case "$arg" in
    --worktree) worktree=default ;;
    --worktree=*)
      worktree=${arg#--worktree=}
      if [[ -z "$worktree" ]]; then
        echo "--worktree= necesita una ruta." >&2
        exit 1
      fi
      ;;
    *) args+=("$arg") ;;
  esac
done
set -- "${args[@]+"${args[@]}"}"

if [[ $# -lt 3 || $# -gt 4 ]]; then
  echo "Uso: manage-branch.sh NUMERO TIPO DESCRIPCION [BASE] [--worktree[=RUTA]]" >&2
  exit 1
fi

number=$1
type=$2
description=$3

if [[ ! "$number" =~ ^[0-9]+$ ]]; then
  echo "El número de issue tiene que ser dígitos." >&2
  exit 1
fi

case "$type" in
  feat|fix|docs|refactor|test|chore|knowledge) ;;
  *)
    echo "El tipo tiene que ser feat, fix, docs, refactor, test, chore o knowledge." >&2
    exit 1
    ;;
esac

if [[ ! "$description" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]]; then
  echo "La descripción va en minúsculas y con guiones." >&2
  exit 1
fi

branch="${number}-${type}-${description}"

git fetch origin

if [[ $# -eq 4 ]]; then
  base=$4
  if [[ ! "$base" =~ ^[A-Za-z0-9._/-]+$ ]]; then
    echo "La base tiene que ser el nombre de una rama." >&2
    exit 1
  fi
else
  base=$(detect_base)
fi

if [[ -n "$worktree" ]]; then
  create_worktree
  exit 0
fi

if git show-ref --verify --quiet "refs/heads/${branch}"; then
  git switch "$branch"
  echo "La rama ${branch} ya existía. Sigues en ella."
  exit 0
fi

if git show-ref --verify --quiet "refs/remotes/origin/${branch}"; then
  git switch --track "origin/${branch}"
  echo "La rama ${branch} ya estaba en origin. Sigues en ella."
  exit 0
fi

start=$(start_point)
git switch --no-track -c "$branch" "$start"
echo "Rama ${branch} creada desde ${start}."
