import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from 'kysely';
import { describe, expect, it } from 'vitest';
import type { Database } from '../../db/types.js';
import { branchStockSql, SELLABLE_KINDS, stockFilterSql } from './available.js';

// Solo compila el SQL (sin base): la regla del disponible tiene que ser la del bot.
const db = new Kysely<Database>({
  dialect: {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (k) => new PostgresIntrospector(k),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  },
});

const compile = (q: { compile: () => { sql: string; parameters: readonly unknown[] } }) =>
  q.compile();

describe('consulta del disponible', () => {
  const { sql, parameters } = compile(
    db.selectFrom('products as p').select(branchStockSql().as('stock')),
  );

  it('resta lo reservado y nunca da negativo', () => {
    expect(sql).toContain('greatest(coalesce(sum(s.on_hand - s.reserved), 0), 0)');
  });

  it('cuenta solo ubicaciones vendibles y activas, sin lotes vencidos', () => {
    expect(sql).toContain('l.kind in ($1, $2)');
    expect(parameters).toEqual([...SELLABLE_KINDS]);
    expect(sql).toContain('and l.is_active');
    // «Hoy» es el del negocio, no el de la sesión de la base (UTC).
    expect(sql).toContain(
      "lots.expires_on is null or lots.expires_on >= (now() at time zone 'America/Argentina/Buenos_Aires')::date",
    );
  });

  it('va por producto y sucursal, con el mínimo, el punto de pedido y el máximo', () => {
    expect(sql).toContain('s.product_id = "p"."id" and s.branch_id = "b"."id"');
    expect(sql).toContain('pbs.min_stock::float8');
    expect(sql).toContain('where b.tenant_id = p.tenant_id and b.is_active');
  });

  it('«Sin stock» es que ninguna sucursal tenga disponible', () => {
    const out = compile(db.selectFrom('products as p').selectAll().where(stockFilterSql('out')));
    expect(out.sql).toContain('not exists');
    expect(out.sql).toMatch(/\) > 0/);
  });

  it('«Bajo mínimo» compara con el mínimo y el punto de pedido de la sucursal', () => {
    const low = compile(db.selectFrom('products as p').selectAll().where(stockFilterSql('low')));
    expect(low.sql).toMatch(/\) < pbs\.min_stock or \(/);
    expect(low.sql).toMatch(/\) <= pbs\.reorder_point\)/);
  });
});
