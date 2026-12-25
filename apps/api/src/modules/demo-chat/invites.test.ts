import { describe, expect, it } from 'vitest';
import { generateDemoCode, hashDemoCode, signupRoles } from './invites.js';

describe('signupRoles (demo:invite --signup)', () => {
  it('sin --role, encargado', () => {
    expect(signupRoles({})).toEqual(['manager']);
  });

  it('con --role, ese rol', () => {
    for (const role of ['owner', 'manager', 'clerk']) expect(signupRoles({ role })).toEqual([role]);
  });

  it('solo lectura no lleva código: se entra sin cuenta', () => {
    expect(() => signupRoles({ role: 'viewer' })).toThrow(
      'Solo lectura no lleva código: se entra sin cuenta',
    );
  });

  it('rechaza un rol que no existe', () => {
    expect(() => signupRoles({ role: 'admin' })).toThrow();
  });

  it('con --all-roles, un código por cada rol con cuenta (sin solo lectura)', () => {
    expect(signupRoles({ allRoles: true })).toEqual(['owner', 'manager', 'clerk']);
  });

  it('no deja mezclar --role con --all-roles', () => {
    expect(() => signupRoles({ role: 'clerk', allRoles: true })).toThrow();
  });
});

describe('códigos de la demo', () => {
  it('el hash no depende de guiones ni mayúsculas', () => {
    const code = generateDemoCode();
    expect(code).toMatch(/^FT-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(hashDemoCode(code.toLowerCase().replaceAll('-', ''))).toBe(hashDemoCode(code));
  });
});
