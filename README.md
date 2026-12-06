# Fasttrack

Sistema de stock para tiendas e hipermercados con un bot de WhatsApp que consulta el catálogo, arma pedidos con envío y lee el comprobante de la transferencia, usando la API de Claude. Proyecto open source de portfolio.

**Demo:** [fasttrack.paoloperini.dev](https://fasttrack.paoloperini.dev) → «Ver la demo (solo lectura)». Los datos se reinician todos los días a las 6 (hora argentina).

## Qué hace

- **Panel de stock** (Ant Design): catálogo, ingresos, egresos, transferencias entre sucursales, ajustes, inventarios por conteo, lotes con vencimiento (FEFO) y escaneo con lector o con la cámara del celular. Libro de movimientos inmutable con costo promedio ponderado.
- **Bot de WhatsApp con Claude**: el cliente pregunta por productos, arma el pedido, elige envío y confirma con un botón. Precios y stock salen siempre de la base, nunca del modelo.
- **Pagos**: el cliente manda la foto del comprobante; Claude la lee, la compara con el pedido y el dueño la aprueba en el panel. El stock se descuenta al entregar y el cliente recibe un aviso en cada paso.
- **Recepción automática de compras** desde el mensaje del proveedor (WhatsApp o un conector MCP con OAuth).
- **Reportes** con tablas resumen que arma un worker (pg-boss, cola en Postgres).

## Probar el bot

La demo usa el número de prueba de Meta, que solo contesta a números autorizados. Si querés probarlo, escribime desde [mi portfolio](https://paoloperini.dev) con tu número y te lo habilito; mientras tanto, el panel de solo lectura muestra los pedidos que llegan.

En el plan gratis la API duerme fuera del horario de la demo (8 a 21, hora argentina): el primer mensaje puede tardar hasta un minuto. Con la API despierta, el bot contesta en menos de 5 segundos.

## Arquitectura

```
WhatsApp ──► Worker de Cloudflare ──► Neon (Postgres)  ◄── API Node en Render
             (fasttrack.paoloperini.dev)                    (Express + pg-boss)
             · panel (archivos estáticos)                    · bot con Claude
             · proxy /api ──────────────────────────────►   · trabajos programados
             · webhook: firma, guarda el evento y 200        · comprobantes en Neon Object Storage
             · cron: mantiene despierta la API
```

- El webhook responde al instante aunque la API esté dormida: el Worker verifica la firma de Meta, guarda el evento crudo con un rol que solo puede insertar y avisa a la API, que lo procesa (con un respaldo cada minuto).
- Monolito modular multi-negocio (`tenant_id` en todo), con topes de gasto: mensajes por cliente y por día, y un tope diario en dólares para Claude.
- Deploy por GitHub Actions después del CI: respaldo en Neon, migraciones, la demo vuelve a la base limpia, deploy en Render y `wrangler deploy`.

## Stack

TypeScript en un monorepo con pnpm: `apps/api` (Express 5, Zod, Kysely, pino, pg-boss, SDK de Anthropic), `apps/web` (React, Vite, Ant Design y el Worker de Cloudflare) y `packages/shared` (esquemas y tipos compartidos). PostgreSQL 17 en Neon.

## Levantar en local

Requiere Node 24 y pnpm.

```bash
pnpm install
cp apps/api/.env.example apps/api/.env   # completar las dos URLs de la base
pnpm db:migrate
pnpm dev                                 # API en :3000, worker y panel en :5180
```

Sin las variables de WhatsApp, Anthropic o S3 la app arranca igual: el canal queda apagado, el bot contesta con eco y los comprobantes quedan en memoria.

## Verificar

```bash
pnpm verificar   # lint (con Prettier), typecheck y unitarios
```

Los tests con base de datos y el E2E (Playwright, con axe) corren en GitHub Actions contra un Postgres de servicio.

## Licencia

[MIT](LICENSE)
