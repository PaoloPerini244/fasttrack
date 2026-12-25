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

describe('Gemini', () => {
  const base = { DATABASE_URL: 'postgresql://app:x@localhost:5432/fasttrack' };

  it('solo acepta modelos de Gemini', () => {
    expect(parseConfig(base).BOT_MODEL).toBe('gemini-3.5-flash-lite');
    expect(() => parseConfig({ ...base, BOT_MODEL: 'otro-modelo' })).toThrow(/BOT_MODEL/);
  });
});
