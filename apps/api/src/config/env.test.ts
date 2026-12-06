import { describe, expect, it } from 'vitest';
import { parseConfig, parseOwnerUrl } from './env.js';

describe('parseConfig', () => {
  it('aplica valores por defecto', () => {
    const config = parseConfig({ DATABASE_URL: 'postgresql://app:x@localhost:5432/fasttrack' });
    expect(config).toMatchObject({ NODE_ENV: 'development', PORT: 3000, LOG_LEVEL: 'info' });
  });

  it('rechaza una URL de base que no es de Postgres', () => {
    expect(() => parseConfig({ DATABASE_URL: 'mysql://localhost/x' })).toThrow(/DATABASE_URL/);
  });

  it('exige DATABASE_URL_OWNER para migrar', () => {
    expect(() => parseOwnerUrl({})).toThrow(/DATABASE_URL_OWNER/);
  });
});

describe('variables S3', () => {
  const base = { DATABASE_URL: 'postgresql://app:x@localhost:5432/fasttrack' };
  const s3 = {
    S3_ENDPOINT: 'https://s3.example.test',
    S3_REGION: 'us-east-1',
    S3_ACCESS_KEY_ID: 'id',
    S3_SECRET_ACCESS_KEY: 'secreto',
    S3_BUCKET: 'fasttrack-comprobantes',
  };

  it('son opcionales en desarrollo', () => {
    expect(parseConfig(base).S3_BUCKET).toBeUndefined();
  });

  it('van todas o ninguna', () => {
    expect(() => parseConfig({ ...base, S3_BUCKET: 'x' })).toThrow(/S3_ENDPOINT/);
  });

  it('son obligatorias en producción', () => {
    expect(() => parseConfig({ ...base, NODE_ENV: 'production' })).toThrow(/S3_BUCKET/);
    expect(parseConfig({ ...base, ...s3, NODE_ENV: 'production' }).S3_BUCKET).toBe(
      'fasttrack-comprobantes',
    );
  });
});
