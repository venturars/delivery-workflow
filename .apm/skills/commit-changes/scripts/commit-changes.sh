#!/usr/bin/env bash
# Hace un commit solo con los ficheros nombrados.
# Antes comprueba el mensaje con check-commit.sh: si no pasa, no crea nada.
# Lo demás que estuviera preparado sigue preparado.

set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=$(git rev-parse --show-toplevel 2>/dev/null) || {
  echo "No es un repositorio git." >&2
  exit 1
}
cd "$root"

if [[ $# -lt 2 ]]; then
  echo "Uso: commit-changes.sh MENSAJE FICHERO [FICHERO...]" >&2
  exit 1
fi

message=$1
shift

bash "${here}/check-commit.sh" "$message"

paths=()
for path in "$@"; do
  case "$path" in
    -A|--all|.)
      echo "No se admite añadir todo el directorio." >&2
      exit 1
      ;;
  esac
  if [[ -d "$path" ]]; then
    echo "No se admite un directorio: ${path}" >&2
    exit 1
  fi
  if [[ ! -e "$path" && ! -L "$path" ]] &&
     ! git ls-files --error-unmatch -- "$path" >/dev/null 2>&1 &&
     ! git cat-file -e "HEAD:${path}" 2>/dev/null; then
    echo "No existe el fichero: ${path}" >&2
    exit 1
  fi
  paths+=("$path")
done

# `git mv` prepara el rename en el índice real: si se nombra uno de sus paths,
# el commit lleva también el otro para no dejar la eliminación colgada.
while IFS=$'\t' read -r status old new; do
  [[ "$status" == R* ]] || continue
  matched=0
  for path in "$@"; do
    if [[ "$path" == "$old" || "$path" == "$new" ]]; then
      matched=1
      break
    fi
  done
  [[ $matched -eq 1 ]] || continue
  for extra in "$old" "$new"; do
    seen=0
    for path in "${paths[@]}"; do
      if [[ "$path" == "$extra" ]]; then
        seen=1
        break
      fi
    done
    if [[ $seen -eq 0 ]]; then
      paths+=("$extra")
    fi
  done
done < <(git diff --cached --name-status -M HEAD)

tmp_index=$(mktemp "${TMPDIR:-/tmp}/commit-changes.XXXXXX")
cleanup() { rm -f "$tmp_index"; }
trap cleanup EXIT

GIT_INDEX_FILE=$tmp_index git read-tree HEAD
GIT_INDEX_FILE=$tmp_index git add -A -- "${paths[@]}"
GIT_INDEX_FILE=$tmp_index git commit -m "$message"

for path in "${paths[@]}"; do
  if [[ -e "$path" || -L "$path" ]] ||
     git ls-files --error-unmatch -- "$path" >/dev/null 2>&1; then
    git add -A -- "$path"
  fi
done

echo "Commit creado: ${message}"
echo "Ficheros:"
printf ' - %s\n' "$@"
