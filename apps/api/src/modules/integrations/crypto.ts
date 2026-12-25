import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { POS_SIGNATURE_WINDOW_SECONDS } from '@fasttrack/shared';

// Secretos de las integraciones de caja: el secreto de firma se guarda cifrado con AES-256-GCM
// (clave maestra `INTEGRATIONS_KEY`, 32 bytes en base64) porque hay que volver a usarlo para
// verificar cada pedido; la clave de API, en cambio, solo como SHA-256 (`hashToken`).

const VERSION = 'v1';

function keyOf(masterKey: string): Buffer {
  const key = Buffer.from(masterKey, 'base64');
  if (key.length !== 32) throw new Error('INTEGRATIONS_KEY tiene que ser de 32 bytes en base64');
  return key;
}

/** `v1.<iv>.<tag>.<cifrado>` en base64url. */
export function encryptSecret(masterKey: string, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyOf(masterKey), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [VERSION, iv, cipher.getAuthTag(), data]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.');
}

export function decryptSecret(masterKey: string, sealed: string): string {
  const [version, iv, tag, data] = sealed.split('.');
  if (version !== VERSION || !iv || !tag || !data) throw new Error('Secreto cifrado inválido');
  const decipher = createDecipheriv('aes-256-gcm', keyOf(masterKey), Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(data, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

/**
 * Lo que se firma: `timestamp.MÉTODO.ruta?query.cuerpo` (la ruta como la ve la API, sin el `/api`
 * del Worker). Con el método y la ruta, una firma de un GET no sirve para otro pedido.
 */
export function signingPayload(timestamp: string, method: string, path: string, body: string) {
  return `${timestamp}.${method.toUpperCase()}.${path}.${body}`;
}

export function sign(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

export type SignatureCheck = 'ok' | 'stale' | 'invalid';

/** Firma en tiempo constante y marca de tiempo (segundos Unix) dentro de la ventana. */
export function checkSignature(input: {
  secret: string;
  timestamp: string | undefined;
  signature: string | undefined;
  method: string;
  path: string;
  body: string;
  nowMs?: number;
}): SignatureCheck {
  const { timestamp, signature } = input;
  if (!timestamp || !/^\d{1,12}$/.test(timestamp) || !signature) return 'invalid';
  const skew = Math.abs((input.nowMs ?? Date.now()) / 1000 - Number(timestamp));
  if (skew > POS_SIGNATURE_WINDOW_SECONDS) return 'stale';
  const expected = Buffer.from(
    sign(input.secret, signingPayload(timestamp, input.method, input.path, input.body)),
  );
  const given = Buffer.from(signature.trim().toLowerCase());
  return given.length === expected.length && timingSafeEqual(given, expected) ? 'ok' : 'invalid';
}
