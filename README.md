# Fasttrack

[![CI](https://github.com/PaoloPerini244/fasttrack/actions/workflows/ci.yml/badge.svg)](https://github.com/PaoloPerini244/fasttrack/actions/workflows/ci.yml)
[![Licencia: MIT](https://img.shields.io/badge/licencia-MIT-blue.svg)](LICENSE)
![Node 24](https://img.shields.io/badge/node-24-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-estricto-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Ant Design](https://img.shields.io/badge/Ant%20Design-6-1677FF?logo=antdesign&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Neon-4169E1?logo=postgresql&logoColor=white)
![Gemini](https://img.shields.io/badge/IA-Gemini-4285F4?logo=googlegemini&logoColor=white)
[![Demo](https://img.shields.io/badge/demo-fasttrack.paoloperini.dev-F38020?logo=cloudflare&logoColor=white)](https://fasttrack.paoloperini.dev)

Sistema de **stock para tiendas e hipermercados** con un **bot de WhatsApp** que consulta el catálogo, arma pedidos con envío y lee el comprobante de la transferencia, usando la API de Gemini (o la de Claude: se elige con una variable).

**[Ver la demo](https://fasttrack.paoloperini.dev)** → «Ver la demo (solo lectura)»

## Qué hace

- **Panel de stock**: catálogo, ingresos, egresos, transferencias entre sucursales, ajustes, inventarios por conteo, lotes con vencimiento (FEFO) y escaneo con lector o con la cámara del celular. Libro de movimientos inmutable con costo promedio ponderado.
- **Bot de WhatsApp con IA**: el cliente pregunta por productos, arma el pedido, elige envío y confirma con un botón. Precios y stock salen siempre de la base, nunca del modelo.
- **Pagos con comprobante**: el cliente manda la foto de la transferencia; la IA la lee y la compara con el pedido, y el dueño la aprueba en el panel. El stock se descuenta al entregar y el cliente recibe un aviso en cada paso.
- **Recepción automática de compras** desde el mensaje del proveedor, por WhatsApp o por un conector MCP con OAuth: si coincide con la orden abierta se registra sola; si no, queda un borrador para revisar en el panel.
- **Reportes** con tablas resumen que arma un worker (pg-boss, cola en Postgres).
- **Topes de gasto**: mensajes por cliente y por día, y un tope diario en dólares para la IA.

## Demo

En <https://fasttrack.paoloperini.dev>, con el botón **«Ver la demo (solo lectura)»**: catálogo, stock y los pedidos que llegan por WhatsApp, sin poder cambiar nada. Los datos se reinician todos los días a las 6 (hora argentina).

**Probá el bot** en <https://fasttrack.paoloperini.dev/probar>, sin login: es el mismo bot que atiende por WhatsApp, con Gemini. Pedile algo («quiero 2 Coca-Cola de 2,25 para Palermo»), confirmá con el botón y después mirá el pedido en **Pedidos** con «Ver la demo». Tiene topes por sesión, por IP y un gasto diario máximo en la IA.

**WhatsApp, listo para activar.** El canal está conectado: el webhook de Meta llega al Worker (firma verificada), se guarda en Neon y la API lo procesa con el mismo bot; las respuestas salen por la Graph API con el token de un usuario del sistema (los números de Argentina se mandan sin el 9, como los guarda Meta). Lo único que falta es del lado de Meta: para enviar mensajes hay que **verificar el negocio** (sin eso, la cuenta de prueba devuelve el error 131031) y registrar un número propio. Con eso hecho, se cargan `WA_PHONE_NUMBER_ID` y `WA_ACCESS_TOKEN` en la API y el bot contesta por WhatsApp sin cambiar código.

En el plan gratis la API duerme fuera del horario de la demo (8 a 21, hora argentina): el primer mensaje puede tardar hasta un minuto. Con la API despierta, el bot contesta en menos de 5 segundos.

## Stack

| Capa          | Tecnología                                                                                                                          |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Frontend      | React 19 + Vite + TypeScript, Ant Design 6, TanStack Query                                                                          |
| Backend       | Node.js 24 + Express 5 + TypeScript (monolito modular), pg-boss                                                                     |
| IA            | Gemini 3.5 Flash-Lite (REST) o Claude (SDK de Anthropic) detrás de una interfaz común, con herramientas y salidas validadas con Zod |
| Mensajería    | WhatsApp Cloud API (Meta)                                                                                                           |
| Base de datos | PostgreSQL 17 en Neon, con Kysely y sus migraciones                                                                                 |
| Validación    | Zod, con esquemas compartidos entre front y back (`packages/shared`)                                                                |
| Calidad       | ESLint, Prettier, Vitest, Supertest, Playwright + axe                                                                               |
| Hosting       | Cloudflare Workers, Render, Neon (base y Object Storage) — todo en planes gratis                                                    |

## Estructura

```text
apps/
  api/        API Express (módulos en src/modules: catálogo, stock, pedidos, pagos, bot, whatsapp, mcp…)
  web/        panel con React + Vite + Ant Design, y el Worker de Cloudflare que lo sirve (worker/)
packages/
  shared/     esquemas Zod y tipos compartidos
```

## Arquitectura y decisiones

```mermaid
flowchart LR
  WA[WhatsApp] --> W[Cloudflare Worker<br/>panel + proxy /api<br/>webhook + cron]
  U[Navegador] --> W
  W -- solo inserta eventos --> DB[(Postgres en Neon<br/>datos + cola pg-boss)]
  W -- INTERNAL_SECRET --> A[API Express + worker<br/>Render]
  A --> DB
  A --> C[API de Gemini]
  A --> S[(Neon Object Storage<br/>comprobantes)]
  A --> WA
```

- **El webhook contesta al instante aunque la API esté dormida.** El Worker verifica la firma de Meta, guarda el evento crudo con un rol que solo puede insertar, responde 200, marca el mensaje como leído y muestra «escribiendo…»; después avisa a la API, que lo procesa (con un respaldo cada minuto).
- **La IA no inventa precios ni stock.** El bot es un flujo con herramientas que consultan la base; confirmar un pedido exige tocar un botón, no basta con que el modelo lo diga.
- **Stock como libro de movimientos inmutable** más saldos, con costo promedio ponderado, FEFO para lotes y reservas que vencen solas.
- **Multi-negocio desde la base**: `tenant_id` en todas las tablas y el negocio se resuelve por el número de WhatsApp que recibe el mensaje.
- **Sin servicios extra**: la cola es pg-boss sobre Postgres (sin Redis) y los reportes usan tablas resumen (sin data warehouse).
- **La API solo atiende a través de Cloudflare.** Todo salvo `/health` exige un secreto compartido que solo tiene el Worker.
- **La demo no se puede romper.** El usuario visitante tiene rol de solo lectura, y la base de la demo es una branch de Neon que se rehace desde la base limpia cada día y en cada deploy.
- **Deploy por GitHub Actions** después del CI: respaldo en Neon, migraciones, reinicio de la demo, deploy en Render y `wrangler deploy`.

## Levantarlo en local

Requisitos: Node.js 24 y pnpm (`corepack enable pnpm`). No hace falta Docker: la base de desarrollo está en [Neon](https://neon.tech) (plan gratis).

```bash
git clone https://github.com/PaoloPerini244/fasttrack.git
cd fasttrack
pnpm install
cp apps/api/.env.example apps/api/.env   # completar las dos URLs de la base
pnpm db:migrate
pnpm dev                                 # API en :3000, worker y panel en :5180
```

Sin las variables de WhatsApp, de la IA (`GEMINI_API_KEY` o `ANTHROPIC_API_KEY`, según `BOT_MODEL`) o S3 la app arranca igual: el canal queda apagado, el bot contesta con eco y los comprobantes quedan en memoria.

## Scripts

| Script                         | Qué hace                                                      |
| ------------------------------ | ------------------------------------------------------------- |
| `pnpm dev`                     | Levanta API, worker y panel en modo desarrollo                |
| `pnpm db:migrate`              | Aplica las migraciones pendientes                             |
| `pnpm db:seed`                 | Carga el negocio, el dueño y el usuario visitante de la demo  |
| `pnpm verificar`               | Lint (con Prettier), typecheck y unitarios                    |
| `pnpm test`                    | Tests unitarios                                               |
| `pnpm test:integration`        | Tests de integración (necesitan una base; corren en el CI)    |
| `pnpm e2e`                     | Tests de punta a punta con Playwright y axe (corren en el CI) |
| `pnpm lint` / `pnpm typecheck` | ESLint, Prettier y tipos                                      |

## Licencia

[MIT](LICENSE)
