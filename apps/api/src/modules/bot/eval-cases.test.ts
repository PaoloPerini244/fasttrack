import { describe, expect, it } from 'vitest';
import { EVAL_CASES, remoteCase } from './eval-cases.js';

const byName = (name: string) => {
  const found = EVAL_CASES.find((c) => c.name === name);
  if (!found) throw new Error(`no hay caso ${name}`);
  return found;
};

describe('remoteCase', () => {
  it('nombra la variante del catálogo publicado y deja los botones igual', () => {
    const c = remoteCase(byName('confirma con el botón y reserva'));
    expect(c.turns[0]).toEqual({ say: '2 leche la serenísima entera y una coca original 2,25 l' });
    expect(c.turns[3]).toEqual({ press: 'confirmar' });
  });

  it('usa los precios y el stock de la demo publicada', () => {
    expect(remoteCase(byName('busca con precio')).expect.match?.test('$3.900')).toBe(true);
    expect(remoteCase(byName('más de lo disponible')).turns[0]).toEqual({
      say: 'quiero 10 chocolates felfort con leche 100 g',
    });
  });

  it('no cambia el caso local', () => {
    expect(byName('busca con precio').expect.match?.test('$3.900')).toBe(false);
  });
});
