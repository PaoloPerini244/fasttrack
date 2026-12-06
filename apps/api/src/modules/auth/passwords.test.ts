import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './passwords.js';

describe('contraseñas', () => {
  it('guarda argon2id y verifica solo la correcta', async () => {
    const stored = await hashPassword('una clave larga');
    expect(stored).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await verifyPassword(stored, 'una clave larga')).toBe(true);
    expect(await verifyPassword(stored, 'otra clave larga')).toBe(false);
  });

  it('un hash roto no tira error, da false', async () => {
    expect(await verifyPassword('no-es-un-hash', 'x')).toBe(false);
  });
});
