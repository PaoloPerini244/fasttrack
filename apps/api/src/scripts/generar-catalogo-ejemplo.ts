// Genera fixtures/catalogo-ejemplo.csv: 300 productos de almacén con códigos EAN-13 válidos,
// presentaciones por bulto, pesables con PLU, sinónimos y proveedores. Es determinista: correrlo de
// nuevo da el mismo archivo. Uso: `pnpm --filter @fasttrack/api catalog:sample`.
import { gs1CheckDigit, IMPORT_COLUMNS } from '@fasttrack/shared';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

interface Base {
  category: string;
  brand: string;
  name: string;
  variants: string[];
  sizes: string[];
  synonyms?: string[];
  supplier: string;
  price: number;
  pack?: number;
}

const BASES: Base[] = [
  {
    category: 'Bebidas',
    brand: 'Branca',
    name: 'Fernet Branca',
    variants: [''],
    sizes: ['450 ml', '750 ml', '1 l'],
    synonyms: ['fernet', 'ferne'],
    supplier: 'Distribuidora Sur',
    price: 9800,
    pack: 6,
  },
  {
    category: 'Bebidas',
    brand: 'Coca-Cola',
    name: 'Gaseosa Coca-Cola',
    variants: ['Original', 'Sin Azúcar', 'Light'],
    sizes: ['500 ml', '1,5 l', '2,25 l'],
    synonyms: ['coca', 'coca cola'],
    supplier: 'Distribuidora Sur',
    price: 2500,
    pack: 6,
  },
  {
    category: 'Bebidas',
    brand: 'Quilmes',
    name: 'Cerveza Quilmes',
    variants: ['Clásica', 'Stout', 'Red Lager'],
    sizes: ['473 ml', '1 l'],
    synonyms: ['birra', 'cerveza'],
    supplier: 'Distribuidora Sur',
    price: 1900,
    pack: 12,
  },
  {
    category: 'Bebidas',
    brand: 'Villavicencio',
    name: 'Agua Mineral Villavicencio',
    variants: ['Sin Gas', 'Con Gas'],
    sizes: ['500 ml', '1,5 l', '2 l'],
    synonyms: ['agua'],
    supplier: 'Distribuidora Sur',
    price: 1200,
    pack: 6,
  },
  {
    category: 'Bebidas',
    brand: 'Cepita',
    name: 'Jugo Cepita',
    variants: ['Naranja', 'Manzana', 'Durazno', 'Multifruta'],
    sizes: ['1 l'],
    synonyms: ['jugo'],
    supplier: 'Distribuidora Sur',
    price: 2100,
    pack: 8,
  },
  {
    category: 'Almacén',
    brand: 'Playadito',
    name: 'Yerba Mate Playadito',
    variants: ['Suave', 'Con Palo'],
    sizes: ['500 g', '1 kg'],
    synonyms: ['yerba', 'mate'],
    supplier: 'Mayorista Litoral',
    price: 3900,
    pack: 10,
  },
  {
    category: 'Almacén',
    brand: 'Taragüí',
    name: 'Yerba Mate Taragüí',
    variants: ['Con Palo', 'Despalada'],
    sizes: ['500 g', '1 kg'],
    synonyms: ['yerba'],
    supplier: 'Mayorista Litoral',
    price: 3600,
    pack: 10,
  },
  {
    category: 'Almacén',
    brand: 'La Serenísima',
    name: 'Dulce de Leche La Serenísima',
    variants: ['Clásico', 'Repostero'],
    sizes: ['250 g', '400 g', '1 kg'],
    synonyms: ['dulce de leche'],
    supplier: 'Lácteos del Centro',
    price: 2700,
    pack: 12,
  },
  {
    category: 'Almacén',
    brand: 'Matarazzo',
    name: 'Fideos Matarazzo',
    variants: ['Spaghetti', 'Tirabuzón', 'Mostachol', 'Moñito', 'Cabello de Ángel'],
    sizes: ['500 g'],
    synonyms: ['fideos', 'pasta'],
    supplier: 'Mayorista Litoral',
    price: 1500,
    pack: 20,
  },
  {
    category: 'Almacén',
    brand: 'Gallo',
    name: 'Arroz Gallo',
    variants: ['Largo Fino', 'Doble Carolina', 'Integral'],
    sizes: ['500 g', '1 kg'],
    synonyms: ['arroz'],
    supplier: 'Mayorista Litoral',
    price: 1800,
    pack: 10,
  },
  {
    category: 'Almacén',
    brand: 'Cocinero',
    name: 'Aceite Cocinero',
    variants: ['Girasol', 'Mezcla'],
    sizes: ['900 ml', '1,5 l'],
    synonyms: ['aceite'],
    supplier: 'Mayorista Litoral',
    price: 3200,
    pack: 12,
  },
  {
    category: 'Almacén',
    brand: 'Ledesma',
    name: 'Azúcar Ledesma',
    variants: ['Común', 'Mascabo'],
    sizes: ['1 kg'],
    synonyms: ['azucar'],
    supplier: 'Mayorista Litoral',
    price: 1400,
    pack: 10,
  },
  {
    category: 'Almacén',
    brand: 'Arcor',
    name: 'Mermelada Arcor',
    variants: ['Durazno', 'Frutilla', 'Ciruela', 'Naranja'],
    sizes: ['454 g'],
    synonyms: ['mermelada'],
    supplier: 'Golosinas Norte',
    price: 2200,
    pack: 12,
  },
  {
    category: 'Almacén',
    brand: 'Knorr',
    name: 'Caldo Knorr',
    variants: ['Gallina', 'Verdura', 'Carne'],
    sizes: ['6 cubos', '12 cubos'],
    synonyms: ['caldo'],
    supplier: 'Mayorista Litoral',
    price: 900,
    pack: 24,
  },
  {
    category: 'Galletitas',
    brand: 'Oreo',
    name: 'Galletitas Oreo',
    variants: ['Original', 'Golden', 'Bañadas'],
    sizes: ['118 g', '354 g'],
    synonyms: ['oreo'],
    supplier: 'Golosinas Norte',
    price: 1300,
    pack: 24,
  },
  {
    category: 'Galletitas',
    brand: 'Terrabusi',
    name: 'Galletitas Terrabusi',
    variants: ['Variedad', 'Express', 'Manón'],
    sizes: ['300 g', '390 g'],
    synonyms: ['galletas'],
    supplier: 'Golosinas Norte',
    price: 1700,
    pack: 20,
  },
  {
    category: 'Galletitas',
    brand: 'Bagley',
    name: 'Galletitas Criollitas',
    variants: ['Originales', 'Sin Sal'],
    sizes: ['3 x 100 g'],
    synonyms: ['criollitas'],
    supplier: 'Golosinas Norte',
    price: 1200,
    pack: 20,
  },
  {
    category: 'Golosinas',
    brand: 'Arcor',
    name: 'Alfajor Arcor',
    variants: ['Chocolate', 'Blanco', 'Triple'],
    sizes: ['unidad'],
    synonyms: ['alfajor'],
    supplier: 'Golosinas Norte',
    price: 700,
    pack: 24,
  },
  {
    category: 'Golosinas',
    brand: 'Havanna',
    name: 'Alfajor Havanna',
    variants: ['Chocolate', 'Merengue'],
    sizes: ['unidad', 'caja x 6'],
    synonyms: ['havana', 'alfajor'],
    supplier: 'Golosinas Norte',
    price: 1500,
    pack: 12,
  },
  {
    category: 'Golosinas',
    brand: 'Felfort',
    name: 'Chocolate Felfort',
    variants: ['Con Leche', 'Amargo', 'Almendras'],
    sizes: ['100 g'],
    synonyms: ['chocolate'],
    supplier: 'Golosinas Norte',
    price: 1600,
    pack: 20,
  },
  {
    category: 'Lácteos',
    brand: 'La Serenísima',
    name: 'Leche La Serenísima',
    variants: ['Entera', 'Descremada', 'Larga Vida'],
    sizes: ['1 l'],
    synonyms: ['leche'],
    supplier: 'Lácteos del Centro',
    price: 1300,
    pack: 12,
  },
  {
    category: 'Lácteos',
    brand: 'Sancor',
    name: 'Yogur Sancor',
    variants: ['Frutilla', 'Vainilla', 'Durazno', 'Natural'],
    sizes: ['190 g', '1 kg'],
    synonyms: ['yogurt', 'yogur'],
    supplier: 'Lácteos del Centro',
    price: 900,
    pack: 12,
  },
  {
    category: 'Lácteos',
    brand: 'La Paulina',
    name: 'Queso Crema La Paulina',
    variants: ['Clásico', 'Light'],
    sizes: ['290 g'],
    synonyms: ['queso crema'],
    supplier: 'Lácteos del Centro',
    price: 2600,
    pack: 12,
  },
  {
    category: 'Lácteos',
    brand: 'Sancor',
    name: 'Manteca Sancor',
    variants: [''],
    sizes: ['100 g', '200 g'],
    synonyms: ['manteca'],
    supplier: 'Lácteos del Centro',
    price: 1900,
    pack: 20,
  },
  {
    category: 'Limpieza',
    brand: 'Magistral',
    name: 'Detergente Magistral',
    variants: ['Limón', 'Ultra', 'Aloe'],
    sizes: ['300 ml', '750 ml'],
    synonyms: ['detergente'],
    supplier: 'Limpieza Total',
    price: 2100,
    pack: 12,
  },
  {
    category: 'Limpieza',
    brand: 'Ayudín',
    name: 'Lavandina Ayudín',
    variants: ['Original', 'Ropa Blanca'],
    sizes: ['1 l', '2 l'],
    synonyms: ['lavandina', 'cloro'],
    supplier: 'Limpieza Total',
    price: 1400,
    pack: 12,
  },
  {
    category: 'Limpieza',
    brand: 'Skip',
    name: 'Jabón Líquido Skip',
    variants: ['Doble Poder', 'Bebé'],
    sizes: ['800 ml', '3 l'],
    synonyms: ['jabon para la ropa'],
    supplier: 'Limpieza Total',
    price: 5200,
    pack: 6,
  },
  {
    category: 'Perfumería',
    brand: 'Colgate',
    name: 'Pasta Dental Colgate',
    variants: ['Total 12', 'Triple Acción', 'Blanqueadora'],
    sizes: ['90 g'],
    synonyms: ['pasta de dientes', 'dentifrico'],
    supplier: 'Limpieza Total',
    price: 2300,
    pack: 12,
  },
  {
    category: 'Perfumería',
    brand: 'Sedal',
    name: 'Shampoo Sedal',
    variants: ['Ceramidas', 'Rizos', 'Liso Perfecto'],
    sizes: ['340 ml', '650 ml'],
    synonyms: ['shampu'],
    supplier: 'Limpieza Total',
    price: 3100,
    pack: 12,
  },
  {
    category: 'Perfumería',
    brand: 'Elite',
    name: 'Papel Higiénico Elite',
    variants: ['Doble Hoja', 'Hoja Simple'],
    sizes: ['4 rollos', '12 rollos'],
    synonyms: ['papel higienico'],
    supplier: 'Limpieza Total',
    price: 2900,
    pack: 8,
  },
];

/** Pesables: se venden por kilo con etiqueta de balanza (PLU). */
const WEIGHABLE = [
  ['Fiambres', 'Queso de Máquina', 'queso'],
  ['Fiambres', 'Jamón Cocido', 'jamon'],
  ['Fiambres', 'Salame Milán', 'salame'],
  ['Fiambres', 'Mortadela', 'mortadela'],
  ['Fiambres', 'Queso Cremoso', 'cremoso'],
  ['Fiambres', 'Queso Reggianito', 'reggianito'],
  ['Verdulería', 'Papa Negra', 'papa'],
  ['Verdulería', 'Cebolla', 'cebolla'],
  ['Verdulería', 'Tomate Redondo', 'tomate'],
  ['Verdulería', 'Banana Ecuador', 'banana'],
  ['Verdulería', 'Manzana Roja', 'manzana'],
  ['Verdulería', 'Zanahoria', 'zanahoria'],
  ['Panadería', 'Pan Francés', 'pan'],
  ['Panadería', 'Facturas Surtidas', 'facturas'],
  ['Carnicería', 'Asado de Tira', 'asado'],
  ['Carnicería', 'Carne Picada Especial', 'picada'],
  ['Carnicería', 'Milanesa de Nalga', 'milanesa'],
  ['Carnicería', 'Pollo Entero', 'pollo'],
] as const;

const TARGET = 300;

function ean13(seq: number): string {
  const body = `779${String(1_000_000_000 + seq).slice(1)}`; // 779 + 9 dígitos = 12
  return body + String(gs1CheckDigit(body));
}

function csvField(value: string | number): string {
  const s = String(value);
  return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildSampleCatalog(): string {
  const lines: string[] = [IMPORT_COLUMNS.join(';')];
  const push = (fields: Record<(typeof IMPORT_COLUMNS)[number], string | number>) =>
    lines.push(IMPORT_COLUMNS.map((c) => csvField(fields[c])).join(';'));

  WEIGHABLE.forEach(([category, name, synonym], i) => {
    push({
      sku: `PES-${String(i + 1).padStart(3, '0')}`,
      nombre: `${name} x kg`,
      descripcion: 'Se vende por peso',
      categoria: category,
      marca: '',
      unidad: 'kg',
      pesable: 'sí',
      plu: String(100 + i),
      iva: category === 'Verdulería' ? '10,5' : '21',
      codigos: '',
      precio: (4000 + i * 650).toFixed(2).replace('.', ','),
      sinonimos: synonym,
      proveedor: category === 'Verdulería' ? 'Mercado Central' : 'Frigorífico Oeste',
      codigo_proveedor: '',
      costo: '',
    });
  });

  // Cada producto en cada variante y tamaño; si no alcanza, también en packs (x 2, x 3).
  const combos = BASES.flatMap((base) =>
    base.sizes.flatMap((size, sizeIdx) =>
      base.variants.map((variant) => ({ base, variant, size, sizeIdx })),
    ),
  );
  let seq = 0;
  for (const pack of [1, 2, 3]) {
    for (const { base, variant, size, sizeIdx } of combos) {
      if (lines.length - 1 >= TARGET) break;
      seq++;
      const unit = ean13(seq);
      const box = ean13(50_000 + seq);
      const name = [base.name, variant, size, pack > 1 ? `Pack x ${pack}` : '']
        .filter(Boolean)
        .join(' ');
      const prefix = base.category
        .slice(0, 3)
        .toUpperCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      const price = Math.round(base.price * (1 + 0.35 * sizeIdx) * pack * 0.95 ** (pack - 1));
      push({
        sku: `${prefix}-${String(seq).padStart(4, '0')}`,
        nombre: name,
        descripcion: '',
        categoria: base.category,
        marca: base.brand,
        unidad: 'unidad',
        pesable: 'no',
        plu: '',
        iva: '21',
        codigos: base.pack && pack === 1 ? `${unit}|${box}*${base.pack}` : unit,
        precio: `${price},00`,
        sinonimos: (base.synonyms ?? []).join('|'),
        proveedor: base.supplier,
        codigo_proveedor: `P${String(seq).padStart(5, '0')}`,
        costo: (base.price * pack * 0.62).toFixed(2).replace('.', ','),
      });
    }
  }
  return lines.join('\n') + '\n';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = new URL('../../fixtures/catalogo-ejemplo.csv', import.meta.url);
  writeFileSync(out, buildSampleCatalog());
  console.log(`Escrito ${fileURLToPath(out)}`);
}
