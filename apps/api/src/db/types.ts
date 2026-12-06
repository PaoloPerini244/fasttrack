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

export interface Database {
  tenants: TenantsTable;
  branches: BranchesTable;
  locations: LocationsTable;
}
