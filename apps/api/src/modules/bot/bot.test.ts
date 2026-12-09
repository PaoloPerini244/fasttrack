import { describe, expect, it } from 'vitest';
import {
  confirmedText,
  fmtDay,
  guardOutput,
  sanitizeInput,
  stateLine,
  summary,
  todayLine,
} from './bot.js';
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
      'opciones_de_entrega',
      'elegir_entrega',
      'pedir_confirmacion',
      'estado_de_mis_pedidos',
      'cancelar_mi_reserva',
      'cambiar_dia',
      'datos_del_negocio',
    ]);
  });
});

describe('reservas en el chat', () => {
  // Jueves 10/12/2026, 18:30 en Buenos Aires (UTC−3).
  const now = new Date('2026-12-10T21:30:00Z');

  it('la fecha de hoy va con la hora del local', () => {
    expect(todayLine(now)).toBe('[Hoy: jueves 10/12/2026, 18:30]');
    expect(fmtDay('2026-12-12')).toBe('sábado 12/12');
  });

  const cart = {
    orderId: 'x',
    lines: [
      {
        productId: 'p',
        name: 'Coca-Cola 2,25 l',
        unit: 'unit',
        quantity: 2,
        unitPrice: 3200,
        lineTotal: 6400,
        available: 10,
      },
    ],
    subtotal: 6400,
    address: null,
    zone: null,
    fulfillment: 'pickup' as const,
    scheduledFor: '2026-12-12',
    total: 6400,
  };

  it('el resumen de un retiro dice el día y que se paga al retirar, sin envío', () => {
    const text = summary(cart);
    expect(text).toMatch(/Retirás en el local el sábado 12\/12; pagás al retirar/);
    expect(text).not.toMatch(/Envío/);
  });

  it('el resumen de un envío trae zona, dirección y día', () => {
    const text = summary({
      ...cart,
      fulfillment: 'delivery',
      address: 'Florida 100',
      zone: { name: 'Centro', fee: 1500, minOrder: 0 },
      total: 7900,
    });
    expect(text).toMatch(/Envío \(Centro\): \$1\.500/);
    expect(text).toMatch(/Entrega: Florida 100 \(sábado 12\/12\)/);
  });

  it('la confirmación depende del modo', () => {
    const base = { number: 7, total: 6400, scheduledFor: '2026-12-12' };
    const pickup = confirmedText(
      { ...base, fulfillment: 'pickup', reservedUntil: new Date('2026-12-12T23:30:00Z') },
      'al alias *X*',
    );
    expect(pickup).toMatch(/Reserva \*#7\* confirmada/);
    expect(pickup).toMatch(
      /Pagás al retirar en el mostrador; te lo guardamos hasta el sábado 12\/12 a las 20:30/,
    );
    expect(pickup).not.toMatch(/transferencia/);
    const delivery = confirmedText(
      { ...base, fulfillment: 'delivery', reservedUntil: new Date('2026-12-10T23:30:00Z') },
      'al alias *X*',
    );
    expect(delivery).toMatch(/Pagá por transferencia al alias \*X\*/);
    expect(delivery).toMatch(/para el sábado 12\/12/);
  });
});

describe('costUsd', () => {
  it('cobra la caché leída a 0,1×', () => {
    const usage = { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 4000 };
    // Flash-Lite: 1000×0,3 + 4000×0,03 + 200×2,5 = 920 por millón
    expect(costUsd('gemini-3.5-flash-lite', usage)).toBeCloseTo(0.00092, 6);
  });
});

describe('estado de la compra para el modelo', () => {
  const days = [
    { date: '2026-12-09', label: 'hoy miércoles 9/12' },
    { date: '2026-12-10', label: 'mañana jueves 10/12' },
  ];
  const empty = {
    lines: [],
    subtotal: 0,
    address: null,
    zone: null,
    fulfillment: 'delivery' as const,
    scheduledFor: null,
    total: null,
  };

  it('con el carrito vacío dice qué falta y los días posibles', () => {
    expect(stateLine(empty, days)).toBe(
      '[Estado: carrito vacío; subtotal $0; entrega sin elegir; sin dirección; días posibles: 2026-12-09 hoy miércoles 9/12, 2026-12-10 mañana jueves 10/12]',
    );
  });

  it('lleva los ids del carrito, la entrega y la zona', () => {
    const line = stateLine(
      {
        ...empty,
        lines: [
          {
            productId: 'p1',
            name: 'Coca-Cola 2,25 l',
            unit: 'unit',
            quantity: 2,
            unitPrice: 3200,
            lineTotal: 6400,
            available: 12,
          },
        ],
        subtotal: 6400,
        address: 'Gurruchaga 300, Villa Crespo',
        zone: { name: 'Palermo', fee: 2500, minOrder: 8000 },
        scheduledFor: '2026-12-10',
      },
      days,
    );
    expect(line).toContain('Coca-Cola 2,25 l ×2 (id p1)');
    expect(line).toContain('entrega envío el 2026-12-10');
    expect(line).toContain('zona Palermo, envío $2500, mínimo $8000');
  });

  it('las líneas del sistema que repite el modelo no salen al cliente', () => {
    expect(guardOutput('[Hoy: miércoles 9/12/2026, 10:00]\n[Estado: carrito vacío]\nHola!')).toBe(
      'Hola!',
    );
    expect(guardOutput('Tenemos [x] opciones')).toBe('Tenemos [x] opciones');
  });
});
