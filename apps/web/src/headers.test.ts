import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('CSP del panel', () => {
  const csp = /Content-Security-Policy: (.+)/.exec(read('../public/_headers'))?.[1] ?? '';
  const directive = (name: string) =>
    csp
      .split(';')
      .map((d) => d.trim())
      .find((d) => d.startsWith(`${name} `)) ?? '';

  it('está completa y sin comodines de host', () => {
    for (const name of [
      'default-src',
      'script-src',
      'object-src',
      'base-uri',
      'frame-ancestors',
      'form-action',
    ]) {
      expect(directive(name), name).not.toBe('');
    }
    expect(csp).not.toMatch(/\*/);
  });

  it('no deja correr scripts en línea ni eval', () => {
    expect(directive('script-src')).toBe("script-src 'self'");
  });

  it('el index no tiene scripts en línea (el modo día/noche va en theme-init.js)', () => {
    const html = read('../index.html');
    for (const tag of html.match(/<script\b[^>]*>/g) ?? []) expect(tag).toMatch(/\ssrc=/);
  });
});
