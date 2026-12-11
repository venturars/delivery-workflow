#!/usr/bin/env bash
# Activa o quita el simple mode: deja o borra .delivery-workflow.yml en staging y lo sube a origin.
# Uso: setup-simple-mode.sh detect | apply [--crear-staging] | reset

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

file=.delivery-workflow.yml
usage="Uso: setup-simple-mode.sh detect | apply [--crear-staging] | reset"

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

has_staging() {
  git show-ref --verify --quiet refs/remotes/origin/staging
}

# Lo que hace falta antes de escribir: sin cambios sin commit, con staging y una rama por defecto distinta.
check_ready() {
  local target
  if ! git diff --quiet || ! git diff --cached --quiet; then
    echo "Hay cambios sin commit. Haz commit o guárdalos antes: hay que cambiar a staging." >&2
    exit 1
  fi
  target=$(default_branch) || {
    echo "No se pudo detectar la rama por defecto de origin." >&2
    exit 1
  }
  if [[ "$target" == staging ]]; then
    echo "La rama por defecto es staging y tiene que ser otra, como main." >&2
    exit 1
  fi
  if ! has_staging; then
    if [[ "$create" != yes ]]; then
      echo "Falta la rama staging en origin. Vuelve a lanzar apply con --crear-staging para crearla desde ${target}." >&2
      exit 1
    fi
    git push -q origin "refs/remotes/origin/${target}:refs/heads/staging"
    git fetch -q origin
    echo "Staging: creada desde ${target}"
  fi
}

# Cambia a staging al día con origin, sin merge.
switch_to_staging() {
  if git show-ref --verify --quiet refs/heads/staging; then
    if ! git merge-base --is-ancestor staging origin/staging; then
      echo "staging local tiene commits que no están en origin. Súbelos o resuélvelo antes." >&2
      exit 1
    fi
    git switch -q staging
    git merge -q --ff-only origin/staging
  else
    git switch -q -c staging --track origin/staging
  fi
}

# Hace commit del fichero, si cambió, y sube staging.
commit_and_push() {
  local message=$1
  if git diff --cached --quiet -- "$file"; then
    echo "Fichero: sin cambios en origin/staging"
    return
  fi
  git commit -q -m "$message" -- "$file"
  git push -q origin staging
  echo "Fichero: subido a origin/staging ($(git rev-parse --short HEAD))"
}

command=${1:-}
create=no
if [[ "$command" == apply && "${2:-}" == --crear-staging && $# -eq 2 ]]; then
  create=yes
elif [[ $# -ne 1 || ! "$command" =~ ^(detect|apply|reset)$ ]]; then
  echo "$usage" >&2
  exit 1
fi

git fetch -q origin

case "$command" in
  detect)
    echo "Rama: $(git symbolic-ref --quiet --short HEAD 2>/dev/null || git rev-parse --short HEAD)"
    echo "Rama por defecto: $(default_branch || echo 'no detectada')"
    if has_staging; then
      echo "Staging en origin: sí"
      if git cat-file -e "origin/staging:${file}" 2>/dev/null; then
        echo "Fichero en origin/staging: sí"
      else
        echo "Fichero en origin/staging: no"
      fi
    else
      echo "Staging en origin: no"
    fi
    if git diff --quiet && git diff --cached --quiet; then
      echo "Cambios sin commit: no"
    else
      echo "Cambios sin commit: sí"
    fi
    ;;
  apply)
    check_ready
    switch_to_staging
    printf 'mode: simple\n' >"$file"
    git add -- "$file"
    commit_and_push "chore: set the simple mode"
    ;;
  reset)
    if ! has_staging || ! git cat-file -e "origin/staging:${file}" 2>/dev/null; then
      echo "Fichero: no está en origin/staging. Ya está en team mode."
      exit 0
    fi
    check_ready
    switch_to_staging
    if [[ -e "$file" || -L "$file" ]]; then
      git rm -q -r -- "$file"
    fi
    commit_and_push "chore: set the team mode"
    ;;
esac
