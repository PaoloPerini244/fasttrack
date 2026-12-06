import type { ColumnType, Generated } from 'kysely';

type CreatedAt = ColumnType<Date, never, never>;
type UpdatedAt = ColumnType<Date, never, Date>;

export interface TenantsTable {
  id: Generated<string>;
  name: string;
  slug: string;
  whatsapp_phone_number_id: string | null;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface BranchesTable {
  id: Generated<string>;
  tenant_id: string;
  code: string;
  name: string;
  address: string | null;
  is_active: Generated<boolean>;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export type LocationKind = 'storage' | 'sales_floor' | 'receiving' | 'quarantine';

export interface LocationsTable {
  id: Generated<string>;
  tenant_id: string;
  branch_id: string;
  code: string;
  name: string;
  kind: LocationKind;
  is_active: Generated<boolean>;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export type Role = 'owner' | 'manager' | 'clerk' | 'viewer';

export interface UsersTable {
  id: Generated<string>;
  email: string;
  name: string;
  password_hash: string;
  is_active: Generated<boolean>;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface MembershipsTable {
  id: Generated<string>;
  tenant_id: string;
  user_id: string;
  role: Role;
  branch_id: string | null;
  is_active: Generated<boolean>;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface SessionsTable {
  id: Generated<string>;
  token_hash: string;
  user_id: string;
  tenant_id: string;
  expires_at: Date;
  ip: string | null;
  user_agent: string | null;
  created_at: CreatedAt;
}

export interface RateLimitsTable {
  key: string;
  count: number;
  expires_at: Date;
}

export interface AuditLogTable {
  id: Generated<string>;
  tenant_id: string;
  actor_user_id: string | null;
  action: string;
  entity: string;
  entity_id: string | null;
  data: ColumnType<unknown, string | undefined, never>;
  ip: string | null;
  created_at: CreatedAt;
}

type Numeric = ColumnType<string, number | string, number | string>;
type NumericDefault = ColumnType<string, number | string | undefined, number | string>;

export interface CategoriesTable {
  id: Generated<string>;
  tenant_id: string;
  parent_id: string | null;
  name: string;
  is_active: Generated<boolean>;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface BrandsTable {
  id: Generated<string>;
  tenant_id: string;
  name: string;
  is_active: Generated<boolean>;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface SuppliersTable extends BrandsTable {
  tax_id: string | null;
  phone: string | null;
  email: string | null;
  notes: string | null;
}

export type ProductUnit = 'unit' | 'kg' | 'l';

export interface ProductsTable {
  id: Generated<string>;
  tenant_id: string;
  sku: string;
  name: string;
  name_norm: ColumnType<string, never, never>;
  description: string | null;
  category_id: string | null;
  brand_id: string | null;
  unit: ProductUnit;
  is_weighable: Generated<boolean>;
  plu: string | null;
  vat_rate: NumericDefault;
  tracks_lots: Generated<boolean>;
  tracks_expiry: Generated<boolean>;
  is_active: Generated<boolean>;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export type BarcodeKind = 'ean13' | 'ean8' | 'upca' | 'gtin14' | 'internal';

export interface ProductBarcodesTable {
  id: Generated<string>;
  tenant_id: string;
  product_id: string;
  code: string;
  kind: BarcodeKind;
  factor: NumericDefault;
  created_at: CreatedAt;
}

export interface ProductSynonymsTable {
  id: Generated<string>;
  tenant_id: string;
  product_id: string;
  term: string;
  term_norm: ColumnType<string, never, never>;
  created_at: CreatedAt;
}

export interface SupplierProductsTable {
  tenant_id: string;
  supplier_id: string;
  product_id: string;
  supplier_code: string | null;
  last_cost: ColumnType<string | null, number | string | null, number | string | null>;
  purchase_factor: NumericDefault;
  updated_at: UpdatedAt;
}

export interface PriceListsTable {
  id: Generated<string>;
  tenant_id: string;
  code: string;
  name: string;
  is_default: Generated<boolean>;
  is_active: Generated<boolean>;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface PricesTable {
  id: Generated<string>;
  tenant_id: string;
  price_list_id: string;
  product_id: string;
  price: Numeric;
  valid_from: ColumnType<Date, Date | undefined, never>;
  valid_to: ColumnType<Date | null, Date | null | undefined, Date | null>;
  created_by: string | null;
  created_at: CreatedAt;
}

export interface Database {
  tenants: TenantsTable;
  branches: BranchesTable;
  locations: LocationsTable;
  users: UsersTable;
  memberships: MembershipsTable;
  sessions: SessionsTable;
  rate_limits: RateLimitsTable;
  audit_log: AuditLogTable;
  categories: CategoriesTable;
  brands: BrandsTable;
  suppliers: SuppliersTable;
  products: ProductsTable;
  product_barcodes: ProductBarcodesTable;
  product_synonyms: ProductSynonymsTable;
  supplier_products: SupplierProductsTable;
  price_lists: PriceListsTable;
  prices: PricesTable;
}
