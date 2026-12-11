#!/usr/bin/env bash
# Adelanta la rama base local a su remoto solo en fast-forward.
# Con --simple, también cambia a staging.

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

solo=no
if [[ $# -eq 1 && "$1" == --simple ]]; then
  solo=yes
elif [[ $# -gt 0 ]]; then
  echo "Uso: pull-changes.sh [--simple]" >&2
  exit 1
fi

git fetch origin

base=$(detect_base)

if [[ "$solo" == yes && "$base" != staging ]]; then
  echo "En simple mode la rama base es staging, no ${base}." >&2
  exit 1
fi

if ! git show-ref --verify --quiet "refs/remotes/origin/${base}"; then
  echo "No existe origin/${base}." >&2
  exit 1
fi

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

# Con la base abierta en otro worktree, git no deja moverla: se deja como está.
# manage-branch crea la rama de trabajo desde origin/<base>, que ya está al día.
if [[ $(git rev-parse --abbrev-ref HEAD) != "$base" ]]; then
  other=$(worktree_of "$base")
  if [[ -n "$other" ]]; then
    if [[ "$solo" == yes ]]; then
      echo "${base} está abierta en otro worktree (${other}). En simple mode se trabaja en ${base}: sigue desde esa copia." >&2
      exit 1
    fi
    echo "${base} está abierta en otro worktree (${other}): no se mueve. Las ramas nuevas salen de origin/${base}, en $(git rev-parse --short "origin/${base}")."
    exit 0
  fi
fi

if git show-ref --verify --quiet "refs/heads/${base}"; then
  if ! git merge-base --is-ancestor "$base" "origin/${base}"; then
    echo "${base} no se puede adelantar en fast-forward." >&2
    exit 1
  fi
  if [[ $(git rev-parse --abbrev-ref HEAD) == "$base" ]]; then
    git merge --ff-only "origin/${base}"
  elif [[ "$solo" == yes ]]; then
    # Git solo actualiza la rama si puede cambiar a ella.
    git switch -C "$base" "origin/${base}"
  else
    git branch -f "$base" "origin/${base}"
  fi
elif [[ "$solo" == yes ]]; then
  git switch -c "$base" "origin/${base}"
else
  git branch "$base" "origin/${base}"
fi

echo "${base} quedó en $(git rev-parse --short "$base")."
