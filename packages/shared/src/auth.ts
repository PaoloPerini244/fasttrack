import { z } from 'zod';

/** Roles de 📦 Reglas de negocio de stock › 13. Permisos y auditoría. */
export const ROLES = ['owner', 'manager', 'clerk', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  owner: 'Dueño',
  manager: 'Encargado',
  clerk: 'Repositor / cajero',
  viewer: 'Solo lectura',
};

export const PERMISSIONS = [
  'users.manage',
  'branches.read',
  'branches.manage',
  'catalog.read',
  'catalog.manage',
  'stock.read',
  'stock.scan',
  'stock.receive',
  'stock.transfer',
  'stock.adjust',
  'counts.approve',
  'prices.manage',
  'audit.read',
  'orders.read',
  'orders.manage',
  'replenishment.manage',
  'integrations.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: PERMISSIONS,
  manager: [
    'branches.read',
    'catalog.read',
    'catalog.manage',
    'stock.read',
    'stock.scan',
    'stock.receive',
    'stock.transfer',
    'stock.adjust',
    'counts.approve',
    'orders.read',
    'orders.manage',
  ],
  clerk: ['branches.read', 'catalog.read', 'stock.read', 'stock.scan', 'orders.read'],
  viewer: ['branches.read', 'catalog.read', 'stock.read', 'orders.read'],
};

export function permissionsOf(role: Role): readonly Permission[] {
  return ROLE_PERMISSIONS[role];
}

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ error: 'Mail inválido' }));

/** OWASP: mínimo 12 sin reglas de composición; tope para no gastar argon2 en textos enormes. */
export const passwordSchema = z
  .string()
  .min(12, { error: 'Mínimo 12 caracteres' })
  .max(128, { error: 'Máximo 128 caracteres' });

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const meSchema = z.object({
  user: z.object({ id: z.uuid(), email: z.string(), name: z.string() }),
  tenant: z.object({ id: z.uuid(), name: z.string() }),
  role: z.enum(ROLES),
  branchId: z.uuid().nullable(),
  permissions: z.array(z.enum(PERMISSIONS)),
});
export type Me = z.infer<typeof meSchema>;

const nameSchema = z.string().trim().min(1, { error: 'Obligatorio' }).max(120);
const codeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9_-]{0,31}$/, { error: 'Letras, números, guion; hasta 32' });

/** Un dueño ve todo; los demás roles pueden quedar atados a una sucursal. */
const roleBranchRefine = (v: { role?: Role | undefined; branchId?: string | null | undefined }) =>
  !(v.role === 'owner' && v.branchId);
const roleBranchMessage = { error: 'El dueño no se ata a una sucursal', path: ['branchId'] };

export const createUserSchema = z
  .object({
    email: emailSchema,
    name: nameSchema,
    password: passwordSchema,
    role: z.enum(ROLES),
    branchId: z.uuid().nullable().default(null),
  })
  .refine(roleBranchRefine, roleBranchMessage);
export type CreateUserInput = z.input<typeof createUserSchema>;

/** Crear cuenta en la demo: exige un código de invitación para cuentas (`pnpm demo:invite --signup`). */
export const signupSchema = z.object({
  code: z.string().trim().min(1, { error: 'Escribí el código' }).max(64),
  name: nameSchema,
  email: emailSchema,
  password: passwordSchema,
});
export type SignupInput = z.input<typeof signupSchema>;

export const updateUserSchema = z
  .object({
    name: nameSchema.optional(),
    role: z.enum(ROLES).optional(),
    branchId: z.uuid().nullable().optional(),
    isActive: z.boolean().optional(),
    password: passwordSchema.optional(),
  })
  .refine(roleBranchRefine, roleBranchMessage);
export type UpdateUserInput = z.input<typeof updateUserSchema>;

export const userSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  name: z.string(),
  role: z.enum(ROLES),
  branchId: z.uuid().nullable(),
  isActive: z.boolean(),
});
export type User = z.infer<typeof userSchema>;

export const LOCATION_KINDS = ['storage', 'sales_floor', 'receiving', 'quarantine'] as const;
export const LOCATION_KIND_LABELS: Record<(typeof LOCATION_KINDS)[number], string> = {
  storage: 'Depósito',
  sales_floor: 'Salón de ventas',
  receiving: 'Recepción',
  quarantine: 'Cuarentena',
};

const branchFields = {
  code: codeSchema,
  name: nameSchema,
  address: z.string().trim().max(200).nullable(),
  isActive: z.boolean(),
  /** 📦 › 8. Stock negativo: prohibido por defecto; si se permite, el movimiento queda para revisar. */
  allowNegativeStock: z.boolean(),
};
export const branchInputSchema = z.object({
  ...branchFields,
  address: branchFields.address.default(null),
  isActive: branchFields.isActive.default(true),
  allowNegativeStock: branchFields.allowNegativeStock.default(false),
});
/** Edición parcial: sin valores por defecto, lo que no viene no cambia. */
export const branchPatchSchema = z.object(branchFields).partial();
export type BranchInput = z.input<typeof branchInputSchema>;

export const branchSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  address: z.string().nullable(),
  isActive: z.boolean(),
  allowNegativeStock: z.boolean(),
});
export type Branch = z.infer<typeof branchSchema>;

const locationFields = {
  code: codeSchema,
  name: nameSchema,
  kind: z.enum(LOCATION_KINDS),
  isActive: z.boolean(),
};
export const locationInputSchema = z.object({
  ...locationFields,
  isActive: locationFields.isActive.default(true),
});
export const locationPatchSchema = z.object(locationFields).partial();
export type LocationInput = z.input<typeof locationInputSchema>;

export const locationSchema = z.object({
  id: z.uuid(),
  branchId: z.uuid(),
  code: z.string(),
  name: z.string(),
  kind: z.enum(LOCATION_KINDS),
  isActive: z.boolean(),
});
export type Location = z.infer<typeof locationSchema>;
