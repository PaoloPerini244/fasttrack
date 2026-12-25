import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { checkSignature, decryptSecret, encryptSecret, sign, signingPayload } from './crypto.js';

const masterKey = randomBytes(32).toString('base64');
const secret = 'ft_sig_prueba';
const now = 1_800_000_000_000;
const ts = String(now / 1000);

function signed(overrides: Partial<Parameters<typeof checkSignature>[0]> = {}) {
  const body = '{"type":"sale"}';
  return checkSignature({
    secret,
    timestamp: ts,
    signature: sign(secret, signingPayload(ts, 'POST', '/v1/integrations/pos/sales', body)),
    method: 'POST',
    path: '/v1/integrations/pos/sales',
    body,
    nowMs: now,
    ...overrides,
  });
}

describe('secretos cifrados', () => {
  it('cifra y descifra con la clave maestra', () => {
    const sealed = encryptSecret(masterKey, secret);
    expect(sealed).not.toContain(secret);
    expect(decryptSecret(masterKey, sealed)).toBe(secret);
  });

  it('cada cifrado usa otro IV', () => {
    expect(encryptSecret(masterKey, secret)).not.toBe(encryptSecret(masterKey, secret));
  });

  it('con otra clave o un cifrado alterado, falla', () => {
    const sealed = encryptSecret(masterKey, secret);
    expect(() => decryptSecret(randomBytes(32).toString('base64'), sealed)).toThrow();
    const parts = sealed.split('.');
    parts[3] = Buffer.from('otro').toString('base64url');
    expect(() => decryptSecret(masterKey, parts.join('.'))).toThrow();
  });

  it('exige una clave de 32 bytes', () => {
    expect(() => encryptSecret(randomBytes(16).toString('base64'), secret)).toThrow(/32 bytes/);
  });
});

describe('firma de la caja', () => {
  it('acepta la firma correcta', () => {
    expect(signed()).toBe('ok');
  });

  it('rechaza un cuerpo, una ruta o un método distintos', () => {
    expect(signed({ body: '{"type":"void"}' })).toBe('invalid');
    expect(signed({ path: '/v1/integrations/pos/products' })).toBe('invalid');
    expect(signed({ method: 'PUT' })).toBe('invalid');
  });

  it('rechaza otro secreto, sin firma o con una firma de otro largo', () => {
    expect(signed({ secret: 'otro' })).toBe('invalid');
    expect(signed({ signature: undefined })).toBe('invalid');
    expect(signed({ signature: 'abc' })).toBe('invalid');
  });

  it('rechaza una marca de tiempo de más de 5 minutos (en los dos sentidos)', () => {
    expect(signed({ nowMs: now + 301_000 })).toBe('stale');
    expect(signed({ nowMs: now - 301_000 })).toBe('stale');
    expect(signed({ nowMs: now + 299_000 })).toBe('ok');
    expect(signed({ timestamp: 'ayer' })).toBe('invalid');
  });
});
