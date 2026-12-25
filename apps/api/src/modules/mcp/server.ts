import { createHash } from 'node:crypto';
import { deliveredLineSchema } from '@fasttrack/shared';
import {
  getOAuthProtectedResourceMetadataUrl,
  requireBearerAuth,
} from '@modelcontextprotocol/express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, McpServer, type McpServerFactory } from '@modelcontextprotocol/server';
import { mcpAuthRouter } from '@modelcontextprotocol/server-legacy/auth';
import express, { Router } from 'express';
import { sql } from 'kysely';
import { z } from 'zod';
import type { Db } from '../../db/index.js';
import { AppError } from '../../http/errors.js';
import type { Actor } from '../inventory/service.js';
import {
  describeResult,
  listSupplierReceipts,
  norm,
  registerDelivery,
} from '../supplier-receipts/service.js';
import {
  activeCaller,
  createOAuthProvider,
  MCP_SCOPE,
  oauthLoginRoutes,
  type McpCaller,
} from './oauth.js';

// Servidor MCP remoto del sistema (Hito 8.5): un cliente MCP, conectado con el usuario de Fasttrack,
// carga la recepción que el proveedor mandó por mensaje. El canal y el usuario quedan en la
// recepción y en la auditoría.

const json = (data: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(data) }],
});
const fail = (message: string) => ({
  content: [{ type: 'text' as const, text: message }],
  isError: true,
});

async function actorOf(db: Db, extra: unknown): Promise<Actor> {
  const caller = extra as McpCaller | undefined;
  const m = caller && (await activeCaller(db, caller.userId, caller.tenantId));
  if (!caller || !m) throw new AppError(403, 'forbidden', 'Sin permiso para cargar recepciones');
  return { tenantId: caller.tenantId, userId: caller.userId, branchId: m.branchId };
}

/** Proveedor por nombre (o parte) dentro del negocio; ambiguo o inexistente, error. */
async function supplierByName(db: Db, tenantId: string, name: string) {
  const all = await db
    .selectFrom('suppliers')
    .select(['id', 'name'])
    .where('tenant_id', '=', tenantId)
    .where('is_active', '=', true)
    .execute();
  const wanted = norm(name);
  const rows = all.filter((r) => norm(r.name).includes(wanted));
  const exact = rows.filter((r) => norm(r.name) === wanted);
  const pick = exact.length === 1 ? exact : rows;
  if (pick.length !== 1) {
    throw new AppError(
      422,
      'validation_error',
      pick.length
        ? `Hay varios proveedores: ${pick.map((r) => r.name).join(', ')}`
        : 'No existe ese proveedor',
    );
  }
  return pick[0] as { id: string; name: string };
}

export function buildMcpServer(db: Db): McpServerFactory {
  return (ctx) => {
    const server = new McpServer({ name: 'fasttrack', version: '1.0.0' });
    const extra = ctx.authInfo?.extra;
    const guard =
      <A>(fn: (actor: Actor, args: A) => Promise<ReturnType<typeof json>>) =>
      async (args: A) => {
        try {
          return await fn(await actorOf(db, extra), args);
        } catch (error) {
          if (error instanceof AppError) return fail(error.message);
          throw error;
        }
      };

    server.registerTool(
      'listar_ordenes_abiertas',
      {
        description:
          'Órdenes de compra abiertas o recibidas en parte, con sus productos y lo pendiente. Filtrá por proveedor si lo sabés.',
        inputSchema: z.object({ proveedor: z.string().max(200).optional() }),
      },
      guard(async (actor, { proveedor }) => {
        const supplier = proveedor
          ? await supplierByName(db, actor.tenantId, proveedor)
          : undefined;
        const rows = await db
          .selectFrom('purchase_orders as o')
          .innerJoin('suppliers as s', 's.id', 'o.supplier_id')
          .innerJoin('purchase_order_lines as pl', 'pl.order_id', 'o.id')
          .innerJoin('products as p', 'p.id', 'pl.product_id')
          .select([
            sql<number>`o.number::int`.as('numero'),
            's.name as proveedor',
            'p.name as producto',
            'p.sku',
            sql<string>`(pl.quantity - pl.received_quantity)::text`.as('pendiente'),
            sql<string>`pl.unit_cost::text`.as('costo'),
          ])
          .where('o.tenant_id', '=', actor.tenantId)
          .where('o.status', 'in', ['open', 'partial'])
          .$if(actor.branchId !== null, (q) => q.where('o.branch_id', '=', actor.branchId ?? ''))
          .$if(supplier !== undefined, (q) => q.where('o.supplier_id', '=', supplier?.id ?? ''))
          .orderBy('o.number')
          .limit(300)
          .execute();
        return json(rows);
      }),
    );

    server.registerTool(
      'registrar_recepcion',
      {
        description:
          'Carga lo que el proveedor dice que entregó (pasá el mensaje original en texto y una línea por producto). Si coincide con su orden abierta se registra; si no, queda un borrador para revisar en el panel. El mismo texto no se carga dos veces.',
        inputSchema: z.object({
          proveedor: z.string().min(1).max(200),
          texto: z.string().min(1).max(4000),
          numeroOrden: z.number().int().positive().optional(),
          lineas: z.array(deliveredLineSchema).min(1).max(200),
        }),
      },
      guard(async (actor, args) => {
        const supplier = await supplierByName(db, actor.tenantId, args.proveedor);
        // Idempotencia: mismo usuario, proveedor y texto = el mismo mensaje.
        const sourceRef = createHash('sha256')
          .update(`${actor.userId ?? ''}|${supplier.id}|${args.texto.trim()}`)
          .digest('hex');
        const result = await registerDelivery(db, {
          tenantId: actor.tenantId,
          supplierId: supplier.id,
          channel: 'mcp',
          sourceRef,
          text: args.texto,
          userId: actor.userId,
          branchId: actor.branchId,
          ...(args.numeroOrden !== undefined && { orderNumber: args.numeroOrden }),
          lines: args.lineas,
        });
        return json({
          id: result.id,
          estado: result.status,
          yaCargado: result.replayed,
          resumen: describeResult(result),
        });
      }),
    );

    server.registerTool(
      'ver_borrador',
      {
        description:
          'Un borrador o recepción cargada desde un mensaje del proveedor, con sus diferencias.',
        inputSchema: z.object({ id: z.uuid() }),
      },
      guard(async (actor, { id }) => {
        const found = (await listSupplierReceipts(db, actor)).find((r) => r.id === id);
        return found ? json(found) : fail('No existe ese borrador');
      }),
    );
    return server;
  };
}

/** OAuth (metadatos, registro, authorize, token) + login + `/mcp` protegido por token. */
export function mcpRoutes(db: Db, publicUrl: string): Router {
  const router = Router();
  const issuerUrl = new URL(publicUrl);
  const mcpUrl = new URL('/mcp', issuerUrl);
  router.use(
    mcpAuthRouter({
      provider: createOAuthProvider(db),
      issuerUrl,
      resourceServerUrl: mcpUrl,
      resourceName: 'Fasttrack',
      scopesSupported: [MCP_SCOPE],
    }),
  );
  router.use(oauthLoginRoutes(db));
  const auth = requireBearerAuth({
    verifier: createOAuthProvider(db),
    requiredScopes: [MCP_SCOPE],
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
  });
  const node = toNodeHandler(createMcpHandler(buildMcpServer(db)));
  router.all(
    '/mcp',
    express.json({ limit: '200kb' }),
    auth,
    (req, res) => void node(req, res, req.body),
  );
  return router;
}
