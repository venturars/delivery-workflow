#!/usr/bin/env bash
# Sube HEAD a origin y fija el upstream. No admite force push.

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

for arg in "$@"; do
  case "$arg" in
    -f|--force|--force-with-lease|--force-with-lease=*)
      echo "No se admite el force push." >&2
      exit 1
      ;;
    *)
      echo "launch-push.sh no recibe argumentos." >&2
      exit 1
      ;;
  esac
done

git push -u origin HEAD
echo "Rama $(git rev-parse --abbrev-ref HEAD) subida a origin."
