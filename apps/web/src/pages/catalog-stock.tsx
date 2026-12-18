import type { BranchStock, StockStatus } from '@fasttrack/shared';
import { Flex, InputNumber, Table, Tag, Typography } from 'antd';
import { ProgressButton, SavedPulse } from '../craft/index.js';
import { useState } from 'react';
import { formatQty } from './stock-forms.js';

/** «Sin stock» o «Bajo mínimo», a partir del disponible; nada si está bien. */
export function StockTag({ status }: { status: StockStatus }) {
  if (status === 'out') return <Tag color="error">Sin stock</Tag>;
  if (status === 'low') return <Tag color="warning">Bajo mínimo</Tag>;
  return null;
}

export const availableCell = (available: number, status: StockStatus) => (
  <Flex gap={4} justify="end" wrap>
    <StockTag status={status} />
    {formatQty(String(available))}
  </Flex>
);

type Limits = Pick<BranchStock, 'minStock' | 'reorderPoint' | 'maxStock'>;

/** Disponible por sucursal, con mínimo, punto de pedido y máximo editables. */
export function BranchStockTable({
  stock,
  canEdit,
  onSave,
}: {
  stock: BranchStock[];
  canEdit: boolean;
  onSave: (branchId: string, limits: Limits) => Promise<boolean>;
}) {
  return (
    <>
      <Table<BranchStock>
        rowKey="branchId"
        size="small"
        pagination={false}
        dataSource={stock}
        locale={{ emptyText: 'Sin sucursales' }}
        scroll={{ x: 640 }}
        columns={[
          { title: 'Sucursal', dataIndex: 'branchName' },
          {
            title: 'Disponible',
            dataIndex: 'available',
            align: 'end',
            render: (n: number, b) => availableCell(n, b.status),
          },
          {
            title: 'Mínimo, punto de pedido y máximo',
            key: 'limits',
            render: (_, b) => <LimitsForm branch={b} canEdit={canEdit} onSave={onSave} />,
          },
        ]}
      />
      <Typography.Text type="secondary">
        Disponible = físico − reservado, sin vencidos. «Bajo mínimo» cuando queda por debajo del
        mínimo o llega al punto de pedido.
      </Typography.Text>
    </>
  );
}

function LimitsForm({
  branch,
  canEdit,
  onSave,
}: {
  branch: BranchStock;
  canEdit: boolean;
  onSave: (branchId: string, limits: Limits) => Promise<boolean>;
}) {
  const [limits, setLimits] = useState<Limits>({
    minStock: branch.minStock,
    reorderPoint: branch.reorderPoint,
    maxStock: branch.maxStock,
  });
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState(0);
  const field = (key: keyof Limits, label: string) => (
    <InputNumber<number>
      aria-label={`${label} en ${branch.branchName}`}
      placeholder={label}
      min={0}
      step={1}
      size="small"
      disabled={!canEdit}
      value={limits[key]}
      style={{ width: 110 }}
      onChange={(v) => {
        setLimits((l) => ({ ...l, [key]: v }));
      }}
    />
  );
  const changed =
    limits.minStock !== branch.minStock ||
    limits.reorderPoint !== branch.reorderPoint ||
    limits.maxStock !== branch.maxStock;

  return (
    <Flex gap="small" wrap align="center">
      {field('minStock', 'Mínimo')}
      {field('reorderPoint', 'Punto de pedido')}
      {field('maxStock', 'Máximo')}
      {canEdit && (
        <ProgressButton
          size="small"
          type="primary"
          disabled={!changed}
          busy={saving}
          onClick={() => {
            setSaving(true);
            void onSave(branch.branchId, limits)
              .then((ok) => {
                if (ok) setSavedAt(Date.now());
              })
              .finally(() => {
                setSaving(false);
              });
          }}
        >
          Guardar
        </ProgressButton>
      )}
      <SavedPulse at={savedAt} />
    </Flex>
  );
}
