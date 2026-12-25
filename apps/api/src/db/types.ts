import type { MovementType } from '@fasttrack/shared';
import type { ColumnType, Generated } from 'kysely';

type CreatedAt = ColumnType<Date, never, never>;
type UpdatedAt = ColumnType<Date, never, Date>;

export type ReplenishmentFrequency = 'daily' | 'weekly' | 'monthly';

export interface TenantsTable {
  id: Generated<string>;
  name: string;
  slug: string;
  count_recount_quantity: NumericDefault;
  count_recount_value: NumericDefault;
  manager_adjust_limit: NumericDefault;
  receipt_price_tolerance: NumericDefault;
  payment_alias: string | null;
  payment_cbu: string | null;
  timezone: Generated<string>;
  reservation_max_days: Generated<number>;
  pickup_grace_minutes: Generated<number>;
  payment_hold_minutes: Generated<number>;
  max_open_reservations: Generated<number>;
  alerts_checked_at: Date | null;
  replenishment_enabled: Generated<boolean>;
  replenishment_frequency: Generated<ReplenishmentFrequency>;
  replenishment_weekday: Generated<number>;
  replenishment_monthday: Generated<number>;
  replenishment_hour: Generated<number>;
  replenishment_last_run_at: Date | null;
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
  allow_negative_stock: Generated<boolean>;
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
  is_preferred: Generated<boolean>;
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

export interface ProductBranchSettingsTable {
  tenant_id: string;
  product_id: string;
  branch_id: string;
  min_stock: Numeric | null;
  reorder_point: Numeric | null;
  max_stock: Numeric | null;
  is_active: Generated<boolean>;
  updated_at: Generated<Date>;
}

export interface LotsTable {
  id: Generated<string>;
  tenant_id: string;
  product_id: string;
  code: string;
  /** `date` llega como string `YYYY-MM-DD` (ver el parser de tipos en db/index.ts). */
  expires_on: string | null;
  created_at: CreatedAt;
}

export type StockOperationKind = 'movement' | 'transfer_send' | 'transfer_receive' | 'reversal';

export interface StockOperationsTable {
  id: Generated<string>;
  tenant_id: string;
  idempotency_key: string;
  kind: StockOperationKind;
  request_hash: string;
  reason: string | null;
  document_ref: string | null;
  reverses_operation_id: string | null;
  user_id: string | null;
  created_at: CreatedAt;
}

export type TransferStatus = 'in_transit' | 'received' | 'cancelled';

export interface TransfersTable {
  id: Generated<string>;
  tenant_id: string;
  from_location_id: string;
  to_location_id: string;
  status: TransferStatus;
  send_operation_id: string;
  receive_operation_id: string | null;
  created_at: CreatedAt;
  received_at: Date | null;
}

export interface TransferLinesTable {
  id: Generated<string>;
  tenant_id: string;
  transfer_id: string;
  product_id: string;
  lot_id: string | null;
  quantity: Numeric;
  unit_cost: Numeric;
  received_quantity: Numeric | null;
}

export interface StockBalancesTable {
  id: Generated<string>;
  tenant_id: string;
  branch_id: string;
  location_id: string;
  product_id: string;
  lot_id: string | null;
  on_hand: NumericDefault;
  reserved: NumericDefault;
  avg_cost: NumericDefault;
  version: Generated<number>;
  updated_at: Generated<Date>;
}

export interface StockMovementsTable {
  id: Generated<string>;
  seq: ColumnType<string, never, never>;
  tenant_id: string;
  operation_id: string;
  branch_id: string;
  location_id: string;
  product_id: string;
  lot_id: string | null;
  type: MovementType;
  quantity: Numeric;
  unit_cost: Numeric;
  balance_after: Numeric;
  avg_cost_after: Numeric;
  needs_review: Generated<boolean>;
  transfer_id: string | null;
  reverses_movement_id: string | null;
  user_id: string | null;
  created_at: CreatedAt;
}

export type PurchaseStatus = 'open' | 'partial' | 'received' | 'closed' | 'cancelled';

export interface PurchaseOrdersTable {
  id: Generated<string>;
  tenant_id: string;
  number: ColumnType<string, never, never>;
  supplier_id: string;
  branch_id: string;
  location_id: string;
  status: ColumnType<PurchaseStatus, PurchaseStatus | undefined, PurchaseStatus>;
  notes: string | null;
  created_by: string | null;
  source: Generated<'manual' | 'auto'>;
  sent_at: Date | null;
  mail_delivery_id: string | null;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface DemoMailRecipientsTable {
  id: Generated<string>;
  tenant_id: string;
  email: string;
  token: string;
  ip: string | null;
  created_at: Generated<Date>;
}

export interface ReplenishmentItemsTable {
  id: Generated<string>;
  tenant_id: string;
  branch_id: string;
  product_id: string;
  supplier_id: string | null;
  first_seen_at: Generated<Date>;
  last_seen_at: Generated<Date>;
  excluded_at: Date | null;
  excluded_by: string | null;
}

export interface PurchaseOrderLinesTable {
  id: Generated<string>;
  tenant_id: string;
  order_id: string;
  product_id: string;
  quantity: Numeric;
  unit_cost: Numeric;
  received_quantity: NumericDefault;
  damaged_quantity: NumericDefault;
}

export interface ReceiptsTable {
  id: Generated<string>;
  tenant_id: string;
  order_id: string;
  operation_id: string;
  notes: string | null;
  user_id: string | null;
  channel: ColumnType<ReceiptChannel, ReceiptChannel | undefined, never>;
  source_text: string | null;
  created_at: CreatedAt;
}

export interface ReceiptLinesTable {
  id: Generated<string>;
  tenant_id: string;
  receipt_id: string;
  order_line_id: string | null;
  product_id: string;
  quantity: Numeric;
  damaged: NumericDefault;
  unit_cost: Numeric;
  lot_code: string | null;
  expires_on: string | null;
}

export type ReceiptChannel = 'panel' | 'mcp';
export type SupplierReceiptStatus = 'registered' | 'draft' | 'confirmed' | 'discarded';

/** Línea entendida de un mensaje del proveedor y cómo se cruzó con la orden. */
export interface SupplierReceiptLine {
  text: string;
  productId: string | null;
  productName: string | null;
  orderLineId: string | null;
  quantity: number;
  unitCost: number | null;
  lotCode: string | null;
  expiresOn: string | null;
  issues: string[];
}

export interface SupplierReceiptsTable {
  id: Generated<string>;
  tenant_id: string;
  supplier_id: string;
  channel: 'mcp';
  source_ref: string;
  source_text: string;
  order_id: string | null;
  status: ColumnType<
    SupplierReceiptStatus,
    SupplierReceiptStatus | undefined,
    SupplierReceiptStatus
  >;
  lines: ColumnType<SupplierReceiptLine[], string, string>;
  issues: ColumnType<string[], string[] | undefined, string[]>;
  receipt_id: string | null;
  created_by: string | null;
  resolved_by: string | null;
  resolved_at: Date | null;
  created_at: CreatedAt;
}

export type CountStatus = 'counting' | 'recount' | 'review' | 'approved' | 'cancelled';

export interface InventoryCountsTable {
  id: Generated<string>;
  tenant_id: string;
  number: ColumnType<string, never, never>;
  branch_id: string;
  location_id: string;
  scope: 'cycle' | 'full';
  category_id: string | null;
  status: ColumnType<CountStatus, CountStatus | undefined, CountStatus>;
  snapshot_seq: ColumnType<string, string | number, string | number>;
  notes: string | null;
  created_by: string | null;
  created_at: CreatedAt;
  submitted_at: Date | null;
  approved_by: string | null;
  approved_at: Date | null;
  operation_id: string | null;
}

export interface InventoryCountLinesTable {
  id: Generated<string>;
  tenant_id: string;
  count_id: string;
  product_id: string;
  expected: Numeric;
  unit_cost: Numeric;
  counted: Numeric | null;
  counted_at: Date | null;
  recount: Numeric | null;
  recounted_at: Date | null;
  needs_recount: Generated<boolean>;
}

export interface StockDailySnapshotsTable {
  tenant_id: string;
  snapshot_date: string;
  branch_id: string;
  location_id: string;
  product_id: string;
  on_hand: Numeric;
  value: Numeric;
  created_at: CreatedAt;
}

export type StockAlertKind = 'below_min' | 'expiring' | 'expired';

export interface StockAlertsTable {
  id: Generated<string>;
  tenant_id: string;
  kind: StockAlertKind;
  branch_id: string;
  product_id: string;
  lot_id: string | null;
  quantity: Numeric;
  threshold: Numeric | null;
  expires_on: string | null;
  first_seen_at: ColumnType<Date, Date | undefined, Date>;
  last_seen_at: ColumnType<Date, Date | undefined, Date>;
  resolved_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
}

export interface CustomersTable {
  id: Generated<string>;
  tenant_id: string;
  /** Id del cliente en el canal (`web:<sesión>`). */
  external_id: string;
  name: string | null;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface ConversationsTable {
  id: Generated<string>;
  tenant_id: string;
  customer_id: string;
  last_inbound_at: Date | null;
  last_outbound_at: Date | null;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

/** Estado de un mensaje: entrante recibido o atendido; saliente enviado o fallido. */
export type MessageStatus =
  'received' | 'handled' | 'pending' | 'accepted' | 'sent' | 'delivered' | 'read' | 'failed';

/** Un paso de la traza de un mensaje: qué pasó y cuántos ms desde que llegó. */
export interface TraceStep {
  step: string;
  ms: number;
  detail?: string;
}

export interface MessagesTable {
  id: Generated<string>;
  tenant_id: string;
  conversation_id: string;
  direction: 'in' | 'out';
  /** Id del entrante en el canal (dedupe); null en los salientes. */
  external_id: string | null;
  kind: string;
  body: string | null;
  payload: unknown;
  status: MessageStatus;
  status_at: ColumnType<Date, Date | undefined, Date>;
  error: unknown;
  reply_to: string | null;
  purpose: 'reply' | 'cap_notice' | 'order_update' | null;
  trace: ColumnType<TraceStep[], string | undefined, string>;
  sent_at: Date | null;
  created_at: ColumnType<Date, Date | undefined, never>;
}

export type OrderStatus =
  | 'cart'
  | 'confirmed'
  | 'payment_reported'
  | 'paid'
  | 'preparing'
  | 'on_the_way'
  | 'delivered'
  | 'cancelled'
  | 'expired';

export interface DeliveryZonesTable {
  id: Generated<string>;
  tenant_id: string;
  branch_id: string;
  name: string;
  keywords: ColumnType<string[], string[] | undefined, string[]>;
  fee: ColumnType<string, string | number | undefined, string | number>;
  min_order: ColumnType<string, string | number | undefined, string | number>;
  is_active: Generated<boolean>;
  created_at: CreatedAt;
}

export type Fulfillment = 'pickup' | 'delivery';

export interface BusinessHoursTable {
  tenant_id: string;
  weekday: number;
  /** 'HH:MM:SS' */
  opens_at: string;
  closes_at: string;
}

export interface OrdersTable {
  id: Generated<string>;
  tenant_id: string;
  number: ColumnType<number, never, never>;
  customer_id: string;
  status: ColumnType<OrderStatus, OrderStatus | undefined, OrderStatus>;
  fulfillment: ColumnType<Fulfillment, Fulfillment | undefined, Fulfillment>;
  /** Día de retiro o entrega ('YYYY-MM-DD'). */
  scheduled_for: ColumnType<string | null, string | null | undefined, string | null>;
  address: string | null;
  zone_id: string | null;
  branch_id: string | null;
  subtotal: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  delivery_fee: ColumnType<
    string | null,
    string | number | null | undefined,
    string | number | null
  >;
  total: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  reserved_until: Date | null;
  confirmed_at: Date | null;
  payment_reported_at: Date | null;
  paid_at: Date | null;
  delivered_at: Date | null;
  cancel_reason: string | null;
  closed_at: Date | null;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface OrderLinesTable {
  id: Generated<string>;
  tenant_id: string;
  order_id: string;
  product_id: string;
  quantity: ColumnType<string, string | number, string | number>;
  unit_price: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  delivered_quantity: ColumnType<
    string | null,
    string | number | null | undefined,
    string | number | null
  >;
}

export interface StockReservationsTable {
  id: Generated<string>;
  tenant_id: string;
  order_id: string;
  balance_id: string;
  product_id: string;
  quantity: ColumnType<string, string | number, never>;
  created_at: CreatedAt;
  released_at: Date | null;
  release_reason: 'cancelled' | 'expired' | 'delivered' | 'partial_pickup' | null;
}

export interface LlmUsageTable {
  id: Generated<string>;
  tenant_id: string;
  conversation_id: string | null;
  message_id: string | null;
  model: string;
  rounds: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_usd: ColumnType<string, string | number, never>;
  ms: number;
  created_at: CreatedAt;
}

export interface OrderEventsTable {
  id: Generated<string>;
  tenant_id: string;
  order_id: string;
  status: OrderStatus;
  note: string | null;
  user_id: string | null;
  message_id: string | null;
  created_at: CreatedAt;
}

export type DemoInviteKind = 'bot' | 'signup';

export interface DemoInvitesTable {
  id: Generated<string>;
  tenant_id: string;
  code_hash: string;
  kind: Generated<DemoInviteKind>;
  /** Rol con el que entra quien crea la cuenta con este código (solo `signup`). */
  role: Generated<Role>;
  label: string;
  expires_at: Date;
  max_messages: number;
  used_messages: Generated<number>;
  revoked_at: Date | null;
  created_at: CreatedAt;
}

export type MailStatus = 'queued' | 'sent' | 'blocked' | 'failed';

export interface MailDeliveriesTable {
  id: Generated<string>;
  tenant_id: string;
  kind: string;
  to_address: string;
  subject: string;
  html: string;
  text_body: string;
  status: Generated<MailStatus>;
  sent_to: string | null;
  attempts: Generated<number>;
  provider_id: string | null;
  last_error: string | null;
  created_at: CreatedAt;
  sent_at: Date | null;
}

export type PosScope = 'catalog.read' | 'catalog.write' | 'stock.read' | 'stock.sales';

export interface PosIntegrationsTable {
  id: Generated<string>;
  tenant_id: string;
  name: string;
  branch_id: string;
  location_id: string;
  price_list_id: string;
  key_prefix: string;
  key_hash: string;
  signing_secret_enc: string;
  scopes: PosScope[];
  status: Generated<'active' | 'revoked'>;
  last_used_at: Date | null;
  revoked_at: Date | null;
  created_by: string | null;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export type PosDocumentKind = 'sale' | 'return' | 'waste' | 'void';

export interface PosDocumentsTable {
  id: Generated<string>;
  tenant_id: string;
  integration_id: string;
  kind: PosDocumentKind;
  external_id: string;
  sale_external_id: string;
  operation_id: string;
  created_at: CreatedAt;
}

export interface Database {
  pos_integrations: PosIntegrationsTable;
  pos_documents: PosDocumentsTable;
  mail_deliveries: MailDeliveriesTable;
  replenishment_items: ReplenishmentItemsTable;
  demo_mail_recipients: DemoMailRecipientsTable;
  demo_invites: DemoInvitesTable;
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
  product_branch_settings: ProductBranchSettingsTable;
  lots: LotsTable;
  stock_operations: StockOperationsTable;
  transfers: TransfersTable;
  transfer_lines: TransferLinesTable;
  stock_balances: StockBalancesTable;
  stock_movements: StockMovementsTable;
  purchase_orders: PurchaseOrdersTable;
  purchase_order_lines: PurchaseOrderLinesTable;
  receipts: ReceiptsTable;
  receipt_lines: ReceiptLinesTable;
  inventory_counts: InventoryCountsTable;
  inventory_count_lines: InventoryCountLinesTable;
  stock_daily_snapshots: StockDailySnapshotsTable;
  stock_alerts: StockAlertsTable;
  customers: CustomersTable;
  conversations: ConversationsTable;
  messages: MessagesTable;
  delivery_zones: DeliveryZonesTable;
  orders: OrdersTable;
  business_hours: BusinessHoursTable;
  order_lines: OrderLinesTable;
  stock_reservations: StockReservationsTable;
  llm_usage: LlmUsageTable;
  order_events: OrderEventsTable;
  supplier_receipts: SupplierReceiptsTable;
  oauth_clients: OAuthClientsTable;
  oauth_requests: OAuthRequestsTable;
  oauth_codes: OAuthCodesTable;
  oauth_tokens: OAuthTokensTable;
}

// ── Servidor MCP con OAuth (0010) ──

export interface OAuthClientsTable {
  client_id: string;
  info: ColumnType<Record<string, unknown>, string, never>;
  created_at: CreatedAt;
}

type TextArray = ColumnType<string[], string[] | undefined, string[]>;

export interface OAuthRequestsTable {
  id: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  state: string | null;
  scopes: TextArray;
  resource: string | null;
  expires_at: Date;
}

export interface OAuthCodesTable {
  code_hash: string;
  client_id: string;
  user_id: string;
  tenant_id: string;
  redirect_uri: string;
  code_challenge: string;
  scopes: TextArray;
  resource: string | null;
  expires_at: Date;
  used_at: Date | null;
}

export interface OAuthTokensTable {
  token_hash: string;
  kind: 'access' | 'refresh';
  client_id: string;
  user_id: string;
  tenant_id: string;
  scopes: TextArray;
  resource: string | null;
  expires_at: Date;
  revoked_at: Date | null;
  created_at: CreatedAt;
}
