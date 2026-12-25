import { describe, expect, it } from 'vitest';
import { can, createUserSchema, loginSchema, permissionsOf, ROLES } from './auth.ts';

describe('permisos por rol', () => {
  it('el dueño puede todo', () => {
    expect(can('owner', 'users.manage')).toBe(true);
    expect(can('owner', 'prices.manage')).toBe(true);
  });

  it('el repositor escanea y ve stock, pero no gestiona usuarios ni sucursales', () => {
    expect(can('clerk', 'stock.scan')).toBe(true);
    expect(can('clerk', 'branches.read')).toBe(true);
    expect(can('clerk', 'users.manage')).toBe(false);
    expect(can('clerk', 'branches.manage')).toBe(false);
    expect(can('clerk', 'stock.adjust')).toBe(false);
  });

  it('solo el dueño gestiona usuarios', () => {
    expect(ROLES.filter((r) => can(r, 'users.manage'))).toEqual(['owner']);
  });

  it('solo lectura no escribe nada', () => {
    expect(permissionsOf('viewer')).toEqual([
      'branches.read',
      'catalog.read',
      'stock.read',
      'orders.read',
    ]);
  });
});

describe('esquemas', () => {
  it('normaliza el mail del login', () => {
    expect(loginSchema.parse({ email: ' Ana@Mail.COM ', password: 'x' }).email).toBe(
      'ana@mail.com',
    );
  });

  it('pide 12 caracteres de contraseña y no ata al dueño a una sucursal', () => {
    const base = { email: 'a@b.co', name: 'A', role: 'clerk' as const };
    expect(createUserSchema.safeParse({ ...base, password: 'corta' }).success).toBe(false);
    expect(
      createUserSchema.safeParse({
        ...base,
        role: 'owner',
        password: 'una clave larga',
        branchId: '0190a5c8-0000-7000-8000-000000000000',
      }).success,
    ).toBe(false);
    expect(createUserSchema.parse({ ...base, password: 'una clave larga' }).branchId).toBeNull();
  });
});
