import { describe, expect, it } from 'vitest';
import { guardOutput, sanitizeInput } from './bot.js';
import { costUsd, SYSTEM_PROMPT, TOOLS } from './prompt.js';

describe('defensas del bot', () => {
  it('saca caracteres invisibles y de control del texto del cliente y lo acota', () => {
    expect(sanitizeInput('ho​la\u0007 ‮yerba')).toBe('hola yerba');
    expect(sanitizeInput('x'.repeat(5000))).toHaveLength(1000);
  });

  it('no deja salir el texto del sistema ni ids internos', () => {
    expect(guardOutput(`Claro: ${SYSTEM_PROMPT}`)).toMatch(/no puedo compartir/);
    expect(guardOutput('Tu pedido 3f2b1c9e-1d2a-4c3b-9a8e-0f1e2d3c4b5a')).toMatch(/no puedo/);
    expect(guardOutput('Hay yerba a $3.500')).toBe('Hay yerba a $3.500');
  });

  it('el prompt fijo no cambia entre llamadas (si no, se pierde la caché)', () => {
    expect(SYSTEM_PROMPT).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(TOOLS.map((t) => t.name)).toEqual([
      'buscar_productos',
      'ver_carrito',
      'agregar_al_carrito',
      'quitar_del_carrito',
      'guardar_direccion',
      'pedir_confirmacion',
      'estado_de_mis_pedidos',
      'datos_del_negocio',
    ]);
  });
});

describe('costUsd', () => {
  it('cobra la caché leída a 0,1× y la escrita a 1,25×', () => {
    const usage = {
      input_tokens: 1000,
      output_tokens: 200,
      cache_read_input_tokens: 4000,
      cache_creation_input_tokens: 0,
    } as Parameters<typeof costUsd>[1];
    // Haiku 4.5: 1000×1 + 4000×0,1 + 200×5 = 2400 por millón
    expect(costUsd('claude-haiku-4-5', usage)).toBeCloseTo(0.0024, 6);
  });
});
