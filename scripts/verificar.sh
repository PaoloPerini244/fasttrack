#!/usr/bin/env bash
# Verificación local: lint (con prettier --check), typecheck y unitarios.
# Los tests con base y el E2E corren en el CI (GitHub Actions), no en la notebook.
set -euo pipefail
cd "$(dirname "$0")/.."
pnpm lint
pnpm typecheck
pnpm test
echo "verificar: todo en verde"
