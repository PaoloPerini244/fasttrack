# Cómo contribuir

1. Abrí un issue contando qué querés cambiar.
2. Creá una rama desde `main`: `feat/…`, `fix/…` o `docs/…`.
3. Commits en [Conventional Commits](https://www.conventionalcommits.org/es/): `feat(orders): retiro en sucursal`.
4. Antes del PR: `pnpm lint && pnpm typecheck && pnpm test`.
5. Abrí el PR a `main`; el CI tiene que quedar en verde.

Reglas del código: TypeScript estricto, validación con Zod en todo lo que entra, componentes de Ant Design (estilos con tokens del tema), precios y stock siempre desde la base (nunca del modelo de IA) y ningún secreto en el repo.

Para entender por qué el código está armado así, leé antes [Arquitectura y decisiones](README.md#arquitectura-y-decisiones).

## Dónde está cada cosa

| Carpeta                         | Qué hay                                                   |
| ------------------------------- | --------------------------------------------------------- |
| `apps/api/src/modules/<módulo>` | Un módulo por dominio, con sus tests                      |
| `apps/api/src/db`               | Conexión, esquema y migraciones                           |
| `apps/api/src/worker.ts`        | Worker de la cola (pg-boss): mails, reposición y reportes |
| `apps/api/test/integration`     | Tests de integración contra Postgres                      |
| `apps/web/src/pages`            | Pantallas del panel y de la demo                          |
| `apps/web/worker`               | Worker de Cloudflare que sirve el panel                   |
| `apps/web/e2e`                  | Tests de punta a punta con Playwright                     |
| `packages/shared`               | Esquemas Zod y tipos compartidos entre front y back       |

Módulos de la API: `auth`, `users`, `branches`, `catalog`, `inventory`, `counts`, `purchases`, `supplier-receipts`, `replenishment`, `orders`, `reports`, `mail`, `bot`, `demo-chat`, `mcp` e `integrations` (caja integrada: `/v1/integrations/pos`).

## Tests

| Tipo        | Comando                 | Dónde corre                           |
| ----------- | ----------------------- | ------------------------------------- |
| Unitarios   | `pnpm test`             | En tu PC, sin base                    |
| Integración | `pnpm test:integration` | En el CI, con un Postgres 17 temporal |
| E2E         | `pnpm e2e`              | En el CI (levanta la API y la web)    |

No hace falta correr integración ni E2E en tu PC: el CI los corre en cada push. Si querés correrlos local, usá un Postgres **descartable** (nunca la base de Neon) con los mismos pasos que `.github/workflows/ci.yml`.
