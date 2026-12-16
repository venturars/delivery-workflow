#!/usr/bin/env bash
# Deja lista la etiqueta feedback en el repositorio destino (por defecto venturars/delivery-workflow).
# Sale con 2 si la cuenta no puede crearla.
# Sale con 3 si falta el token del .env.

set -euo pipefail

repo="${1:-venturars/delivery-workflow}"
label=feedback
color=5319e7
description="Feedback del paquete desde Phoenix local"

source "$(dirname "${BASH_SOURCE[0]}")/../../manage-issue/scripts/gh.sh"
load_github_token || exit 3

if gh label list --repo "$repo" --search "$label" --limit 100 --json name --jq '.[].name' | grep -qix -- "$label"; then
  echo "Etiqueta ${label}: ya existe en ${repo}."
  exit 0
fi

if gh label create "$label" --repo "$repo" --color "$color" --description "$description" >/dev/null 2>&1; then
  echo "Etiqueta ${label}: creada en ${repo}."
  exit 0
fi

echo "Etiqueta ${label}: no se pudo crear en ${repo} con esta cuenta." >&2
exit 2
