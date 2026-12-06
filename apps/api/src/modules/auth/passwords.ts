import { hash, verify } from '@node-rs/argon2';

// argon2id (el algoritmo por defecto) con los parámetros mínimos que recomienda OWASP.
const argonOptions = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };

export function hashPassword(password: string): Promise<string> {
  return hash(password, argonOptions);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

/** Hash de una contraseña que nadie tiene: con mail inexistente se verifica igual (mismo tiempo). */
export const dummyHash = hashPassword('fasttrack-sin-usuario');
