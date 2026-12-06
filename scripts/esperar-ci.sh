#!/usr/bin/env bash
# Espera la corrida del CI (GitHub Actions) del commit actual y dice cómo terminó. Los tests con base y los E2E
# corren solo ahí (skill `tests-en-ci`): una tarea no está terminada hasta que esta corrida queda en verde.
#
# Uso: scripts/esperar-ci.sh            → la corrida de HEAD (hay que haber hecho push)
#      scripts/esperar-ci.sh <sha>      → la de otro commit
# Sale con 0 si pasó y 1 si falló; si falló, imprime el final del log de los pasos que fallaron.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT" || exit 1
SHA="$(git rev-parse "${1:-HEAD}")" || exit 1

# La corrida tarda unos segundos en aparecer después del push.
RUN=""
for _ in $(seq 1 30); do
  RUN="$(gh run list --workflow ci.yml --commit "$SHA" --limit 1 --json databaseId -q '.[0].databaseId' 2>/dev/null)"
  [[ -n "$RUN" ]] && break
  sleep 4
done
[[ -n "$RUN" ]] || { echo "No hay corrida del CI para ${SHA:0:7} (¿falta el push?)"; exit 1; }

echo "CI: corrida $RUN del commit ${SHA:0:7}"
# `gh run watch` a veces corta antes de tiempo (un error de la API): se decide por el estado final de la corrida.
STATUS=""
for _ in $(seq 1 10); do
  gh run watch "$RUN" --interval 30 >/dev/null 2>&1
  STATUS="$(gh run view "$RUN" --json status,conclusion -q '.status + " " + .conclusion' 2>/dev/null)"
  [[ "$STATUS" == completed* ]] && break
  sleep 10
done
if [[ "$STATUS" == "completed success" ]]; then
  echo "✔ CI en verde"
  exit 0
fi
[[ "$STATUS" == completed* ]] || { echo "La corrida $RUN no terminó ($STATUS)"; exit 1; }
echo "✘ CI falló:"
gh run view "$RUN" --json jobs -q '.jobs[] | select(.conclusion == "failure") | "  ✘ \(.name)"'
gh run view "$RUN" --log-failed 2>/dev/null | grep -Ev '^\s*$' | tail -60 | cut -c1-220
echo "Detalle: gh run view $RUN --log-failed"
exit 1
