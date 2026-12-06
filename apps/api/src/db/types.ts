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

export interface Database {
  tenants: TenantsTable;
  branches: BranchesTable;
  locations: LocationsTable;
  users: UsersTable;
  memberships: MembershipsTable;
  sessions: SessionsTable;
  rate_limits: RateLimitsTable;
  audit_log: AuditLogTable;
}
