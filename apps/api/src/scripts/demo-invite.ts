// Invitaciones a la demo con permiso (Hito H). El código se imprime una sola vez: en la base queda
// solo su hash.
//
//   pnpm demo:invite --label "Empresa X" [--days 7] [--messages 60]
//   pnpm demo:invite --signup --label "Empresa X" [--days 7] [--role owner|manager|clerk]
//       (código para crear una cuenta, un solo uso; entra con ese rol, por defecto encargado)
//   pnpm demo:invite --signup --all-roles --label "Empresa X"   (un código por rol, los 3 de una)
//   Solo lectura no lleva código: se entra sin cuenta («Entrar a la demo», POST /v1/auth/demo).
//   pnpm demo:invite --list
//   pnpm demo:invite --revoke FT-XXXX-XXXX-XXXX   (o el id que muestra --list)
//
// En producción lee ~/.fasttrack-prod/prod.env y escribe en las dos branches de Neon: `main` (la
// base limpia, con DATABASE_URL_OWNER) para que la invitación sobreviva al reinicio diario, y
// `demo` (la de la app, con DATABASE_URL) para que sirva ya. Los mensajes usados se cuentan en
// `demo` y vuelven a cero en cada reinicio: el tope es por día. Con --local usa el `.env`.
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { loadDotenv } from '../config/env.js';
import { createDb, type Db } from '../db/index.js';
import { ROLE_LABELS } from '@fasttrack/shared';
import { generateDemoCode, hashDemoCode, signupRoles } from '../modules/demo-chat/invites.js';

const { values: args } = parseArgs({
  options: {
    label: { type: 'string' },
    days: { type: 'string', default: '7' },
    messages: { type: 'string', default: '60' },
    list: { type: 'boolean', default: false },
    signup: { type: 'boolean', default: false },
    role: { type: 'string' },
    'all-roles': { type: 'boolean', default: false },
    revoke: { type: 'string' },
    local: { type: 'boolean', default: false },
  },
});

const PROD_ENV = join(homedir(), '.fasttrack-prod', 'prod.env');
if (args.local) loadDotenv();
else if (existsSync(PROD_ENV)) process.loadEnvFile(PROD_ENV);
else throw new Error(`Falta ${PROD_ENV} (o usá --local)`);

const env = z
  .object({
    DATABASE_URL_OWNER: z.url(),
    DATABASE_URL: z.url().optional(),
    DEMO_TENANT_SLUG: z.string().min(1).default('demo'),
  })
  .parse(process.env);

// En local una sola base; en producción, `main` (dueño) y `demo` (la de la app).
const urls =
  args.local || !env.DATABASE_URL
    ? [env.DATABASE_URL_OWNER]
    : [env.DATABASE_URL_OWNER, env.DATABASE_URL];
const dbs = urls.map((url) => createDb(url, 1));
const app = dbs.at(-1) as Db;

async function tenantId(db: Db): Promise<string> {
  const t = await db
    .selectFrom('tenants')
    .select('id')
    .where('slug', '=', env.DEMO_TENANT_SLUG)
    .executeTakeFirstOrThrow(() => new Error(`No existe el negocio «${env.DEMO_TENANT_SLUG}»`));
  return t.id;
}

try {
  if (args.list) {
    const rows = await app
      .selectFrom('demo_invites')
      .select([
        'id',
        'kind',
        'role',
        'label',
        'expires_at',
        'max_messages',
        'used_messages',
        'revoked_at',
      ])
      .where('tenant_id', '=', await tenantId(app))
      .orderBy('created_at', 'desc')
      .execute();
    const now = new Date();
    console.table(
      rows.map((r) => ({
        id: r.id,
        tipo: r.kind === 'signup' ? 'cuenta' : 'bot',
        rol: r.kind === 'signup' ? r.role : '',
        para: r.label,
        vence: r.expires_at.toISOString().slice(0, 16).replace('T', ' '),
        mensajes: `${r.used_messages}/${r.max_messages}`,
        estado: r.revoked_at ? 'revocada' : r.expires_at <= now ? 'vencida' : 'vigente',
      })),
    );
  } else if (args.revoke) {
    const target = args.revoke.trim();
    const byId = z.uuid().safeParse(target).success;
    let total = 0;
    for (const db of dbs) {
      const res = await db
        .updateTable('demo_invites')
        .set({ revoked_at: new Date() })
        .where(byId ? 'id' : 'code_hash', '=', byId ? target : hashDemoCode(target))
        .where('revoked_at', 'is', null)
        .executeTakeFirst();
      total += Number(res.numUpdatedRows);
    }
    console.log(total > 0 ? 'Invitación revocada.' : 'No encontré una invitación activa con eso.');
  } else {
    const label = z.string().trim().min(1).max(120).parse(args.label);
    const days = z.coerce.number().int().min(1).max(90).parse(args.days);
    // El código de cuenta sirve una sola vez: crea una cuenta.
    const messages = args.signup
      ? 1
      : z.coerce.number().int().min(1).max(1000).parse(args.messages);
    if (!args.signup && (args.role || args['all-roles'])) {
      throw new Error('--role y --all-roles son para códigos de cuenta (--signup)');
    }
    // Sin --signup, un código del bot (el rol no se usa). Con --signup, uno por rol pedido.
    const roles = args.signup
      ? signupRoles({ role: args.role, allRoles: args['all-roles'] })
      : (['manager'] as const);
    const expiresAt = new Date(Date.now() + days * 24 * 60 * 60_000);
    const created: { role: (typeof roles)[number]; code: string }[] = [];
    for (const role of roles) {
      const code = generateDemoCode();
      const id = randomUUID();
      for (const db of dbs) {
        await db
          .insertInto('demo_invites')
          .values({
            id,
            tenant_id: await tenantId(db),
            code_hash: hashDemoCode(code),
            kind: args.signup ? 'signup' : 'bot',
            role,
            label,
            expires_at: expiresAt,
            max_messages: messages,
          })
          .execute();
      }
      created.push({ role, code });
    }
    const vence = expiresAt.toLocaleDateString('es-AR');
    if (args.signup) {
      console.log(
        `${created.length > 1 ? 'Códigos' : 'Código'} para crear una cuenta, para ${label}: vence el ${vence}, una cuenta por código y por día (la demo se reinicia cada día).\n`,
      );
      for (const c of created) {
        console.log(`  ${`${ROLE_LABELS[c.role]} (${c.role})`.padEnd(32)} ${c.code}`);
      }
    } else {
      console.log(`Invitación para ${label}: vence el ${vence}, ${messages} mensajes por día.`);
      console.log(`\n  Código: ${created[0]?.code ?? ''}`);
    }
    console.log('\nGuardalos ahora: no se vuelven a mostrar.');
  }
} finally {
  await Promise.all(dbs.map((db) => db.destroy()));
}
