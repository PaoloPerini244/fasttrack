import { describe, expect, it } from 'vitest';
import { matchZone } from './service.js';

const zones = [
  { name: 'Centro', keywords: ['microcentro', 'san nicolás'] },
  { name: 'Palermo', keywords: ['palermo soho', 'villa crespo'] },
];

describe('matchZone', () => {
  it('reconoce la zona por nombre o palabra clave, sin acentos ni mayúsculas', () => {
    expect(matchZone(zones, 'Av. Corrientes 1234, San Nicolas')?.name).toBe('Centro');
    expect(matchZone(zones, 'Thames 900, PALERMO')?.name).toBe('Palermo');
    expect(matchZone(zones, 'Gurruchaga 300 (Villa Crespo)')?.name).toBe('Palermo');
  });

  it('no confunde palabras parciales ni inventa zona', () => {
    expect(matchZone(zones, 'Calle Centroamérica 10')).toBeUndefined();
    expect(matchZone(zones, 'Ruta 3 km 40, Cañuelas')).toBeUndefined();
  });
});
