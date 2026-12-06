# Fasttrack

Sistema de stock para tiendas e hipermercados con un bot de WhatsApp que consulta el catálogo y toma pedidos con envío, usando la API de Claude. Proyecto open source de portfolio.

## Stack

TypeScript en un monorepo con pnpm: `apps/api` (Express 5, Zod, Kysely, pino), `apps/web` (React, Vite, Ant Design) y `packages/shared` (esquemas y tipos compartidos). PostgreSQL 17 en Neon.

## Levantar en local

Requiere Node 24 y pnpm.

```bash
pnpm install
cp apps/api/.env.example apps/api/.env   # completar las dos URLs de la base
pnpm db:migrate
pnpm dev                                 # API en :3000, panel en :5180
```

## Verificar

```bash
pnpm verificar   # lint (con Prettier), typecheck y unitarios
```

Los tests con base de datos y el E2E (Playwright) corren en GitHub Actions contra un Postgres de servicio.

## Licencia

[MIT](LICENSE)
