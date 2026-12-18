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

Sistema de **stock para tiendas e hipermercados** con un **bot de pedidos por chat** que consulta el catálogo y arma pedidos con retiro o envío, usando la API de Gemini.

**[Ver la demo](https://fasttrack.paoloperini.dev)** → «Ver la demo (solo lectura)»

## Qué hace

- **Reposición automática por mail**: lo que se agota o queda bajo el mínimo se anota solo y, con la frecuencia que elige el dueño (diaria, semanal o mensual, con día y hora), sale **un mail por proveedor** con todo lo acumulado y su orden de compra. En el panel se ve qué se pidió, cuándo y a quién.
- **Catálogo con stock en vivo**: el disponible de cada producto sale de los movimientos y marca «Sin stock» o «Bajo mínimo» solo, sin cargarlo a mano; cada producto tiene su proveedor principal y sus mínimos por sucursal.
- **Panel de stock**: catálogo, ingresos, egresos, transferencias entre sucursales, ajustes, inventarios por conteo, lotes con vencimiento (FEFO) y escaneo con lector o con la cámara del celular. Libro de movimientos inmutable con costo promedio ponderado.
- **Bot de pedidos con IA** («Probá el bot», en la web): el cliente pregunta por productos, arma el pedido, elige retiro o envío y confirma con un botón. Precios y stock salen siempre de la base, nunca del modelo.
- **Pago por transferencia confirmado por una persona**: el dueño marca el pedido como pagado en el panel; el stock se descuenta al entregar y cada paso queda en el historial del pedido.
- **Recepción automática de compras** desde el mensaje del proveedor, cargado por un conector MCP con OAuth: si coincide con la orden abierta se registra sola; si no, queda un borrador para revisar en el panel.
- **Reportes** con tablas resumen que arma un worker (pg-boss, cola en Postgres).
- **Topes de gasto**: mensajes por sesión y por IP, y un tope diario en dólares para la IA.

## Demo

En <https://fasttrack.paoloperini.dev>, con el botón **«Ver la demo (solo lectura)»**: catálogo, stock y los pedidos que llegan por el chat, sin poder cambiar nada. Los datos se reinician todos los días a las 6 (hora argentina).

**Probá la reposición con tu mail:** en la demo, la pantalla **Reposición** tiene la tarjeta **«Probalo con tu mail»**: poné tu dirección y te llega ya el pedido que saldría a los proveedores, completo. Mientras estés anotado, los pedidos automáticos de la demo también te llegan a vos; **«Eliminar mi mail»** (o el enlace del mail) te da de baja.

**Probá el bot** en <https://fasttrack.paoloperini.dev/probar>: una vista doble con el chat del cliente a la izquierda y el sistema del negocio a la derecha. Abrí **«Ver catálogo»** (productos y precios, sin stock), tocá **«Pedir»** o escribile al bot («quiero 2 Coca-Cola de 2,25 para Palermo»), confirmá con el botón y mirá cómo la reserva y el stock reservado aparecen al lado en tiempo real. Tiene topes por sesión, por IP y un gasto diario máximo en la IA.

**La demo es con invitación:** el bot, el catálogo y crear una cuenta piden un código de acceso. Pedímelo por [mail](mailto:paoloperini244@gmail.com?subject=Acceso%20a%20la%20demo%20de%20Fasttrack), [Instagram](https://www.instagram.com/pao_perini22/), [LinkedIn](https://www.linkedin.com/in/paolo-perini-41b251443/) o [GitHub](https://github.com/PaoloPerini244) y te paso uno.

![Vista doble: el cliente pide desde el catálogo y la reserva aparece en el sistema del negocio; después, un recorrido por el panel](.github/media/demo.gif)

En el plan gratis la API duerme fuera del horario de la demo (8 a 21, hora argentina): el primer mensaje puede tardar hasta un minuto. Con la API despierta, el bot contesta en menos de 5 segundos.

## Stack

| Capa          | Tecnología                                                                                                        |
| ------------- | ----------------------------------------------------------------------------------------------------------------- |
| Frontend      | React 19 + Vite + TypeScript, Ant Design 6, TanStack Query                                                        |
| Backend       | Node.js 24 + Express 5 + TypeScript (monolito modular), pg-boss                                                   |
| Mails         | Resend (REST, sin SDK), con cola y reintentos en pg-boss                                                          |
| IA            | Gemini 3.5 Flash-Lite (REST, sin SDK) detrás de una interfaz propia, con herramientas y salidas validadas con Zod |
| Base de datos | PostgreSQL 17 en Neon, con Kysely y sus migraciones                                                               |
| Validación    | Zod, con esquemas compartidos entre front y back (`packages/shared`)                                              |
| Calidad       | ESLint, Prettier, Vitest, Supertest, Playwright + axe                                                             |
| Hosting       | Cloudflare Workers, Render, Neon — todo en planes gratis                                                          |

## Estructura

```text
apps/
  api/        API Express (módulos en src/modules: catálogo, stock, pedidos, bot, demo-chat, mcp…)
  web/        panel con React + Vite + Ant Design, y el Worker de Cloudflare que lo sirve (worker/)
packages/
  shared/     esquemas Zod y tipos compartidos
```

## Arquitectura y decisiones

```mermaid
flowchart LR
  U[Navegador] --> W[Cloudflare Worker<br/>panel + proxy /api + cron]
  W -- INTERNAL_SECRET --> A[API Express + worker<br/>Render]
  A --> DB[(Postgres en Neon<br/>datos + cola pg-boss)]
  A --> C[API de Gemini]
  A --> R[Resend<br/>mails a proveedores]
```

- **La IA no inventa precios ni stock.** El bot es un flujo con herramientas que consultan la base; confirmar un pedido exige tocar un botón, no basta con que el modelo lo diga.
- **Stock como libro de movimientos inmutable** más saldos, con costo promedio ponderado, FEFO para lotes y reservas que vencen solas.
- **Multi-negocio desde la base**: `tenant_id` en todas las tablas y el chat público atiende al negocio de la demo (`DEMO_TENANT_SLUG`).
- **Mails que no se pierden ni se duplican**: cada mail se anota y se encola en la misma transacción que lo origina (si se revierte, no sale), con reintentos y clave de idempotencia. En la demo nunca llegan a un proveedor real: van al visitante que se anotó o a una casilla propia, con tope diario.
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

Sin `GEMINI_API_KEY` la app arranca igual: el chat «Probá el bot» responde 503 (o usa el bot falso con `BOT_FAKE_LLM=true`).

## Scripts

| Script                                     | Qué hace                                                                                                                                                                                                                        |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`                                 | Levanta API, worker y panel en modo desarrollo                                                                                                                                                                                  |
| `pnpm db:migrate`                          | Aplica las migraciones pendientes                                                                                                                                                                                               |
| `pnpm db:seed`                             | Carga el negocio, el dueño y el usuario visitante de la demo                                                                                                                                                                    |
| `pnpm verificar`                           | Lint (con Prettier), typecheck y unitarios                                                                                                                                                                                      |
| `pnpm test`                                | Tests unitarios                                                                                                                                                                                                                 |
| `pnpm test:integration`                    | Tests de integración (necesitan una base; corren en el CI)                                                                                                                                                                      |
| `pnpm e2e`                                 | Tests de punta a punta con Playwright y axe (corren en el CI)                                                                                                                                                                   |
| `pnpm lint` / `pnpm typecheck`             | ESLint, Prettier y tipos                                                                                                                                                                                                        |
| `pnpm --filter @fasttrack/api bot:eval`    | Caja negra del bot: 31 conversaciones con tiempos por paso y controles de calidad (`--target remote` contra la demo publicada, con `DEMO_CODE`, `--compare` con la corrida anterior)                                            |
| `pnpm --filter @fasttrack/api demo:stock`  | Stock inicial de la demo (lo corre el deploy en la base limpia; idempotente)                                                                                                                                                    |
| `pnpm --filter @fasttrack/api demo:invite` | Invitaciones a la demo: `--label "Empresa X" --days 7 --messages 60` crea un código (se muestra una sola vez), `--signup --label "Empresa X"` uno para crear una cuenta, `--list` las lista y `--revoke <código o id>` la corta |

## Licencia

[MIT](LICENSE)
