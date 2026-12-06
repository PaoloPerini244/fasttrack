#!/usr/bin/env bash
# Crea una branch de Neon (copia instantánea de main, la base limpia de la demo) antes de migrar, y deja solo las 3 más
# nuevas de su tipo para no pasar el tope de branches del plan gratis.
# Uso: NEON_API_KEY=... NEON_PROJECT_ID=... scripts/neon-backup-branch.sh <nombre>
set -euo pipefail
name="$1"
neon=(npx --yes neonctl@2 --project-id "$NEON_PROJECT_ID" --output json)

"${neon[@]}" branches create --name "$name" --parent main --no-compute > /dev/null
echo "Branch $name creada"

"${neon[@]}" branches list \
  | jq -r '[(if type == "array" then . else .branches end)[] | select(.name | startswith("deploy-"))] | sort_by(.created_at) | reverse | .[3:] | .[].id' \
  | while read -r id; do
      "${neon[@]}" branches delete "$id" > /dev/null
      echo "Branch vieja $id borrada"
    done
