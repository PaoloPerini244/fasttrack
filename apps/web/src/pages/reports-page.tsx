import { ALERT_KIND_LABELS, ALERT_KINDS, REPORT_PERIODS, type Dashboard } from '@fasttrack/shared';
import {
  Alert,
  Card,
  Col,
  Flex,
  Row,
  Segmented,
  Select,
  Skeleton,
  Statistic,
  Table,
  Tag,
  Typography,
} from 'antd';
import { ScrollRegion } from '../components/scroll-region.js';
import { Handoff } from '../craft/index.js';
import dayjs from 'dayjs';
import { useState } from 'react';
import { useBranches } from '../api/admin.js';
import { useMe } from '../api/auth.js';
import { errorMessage } from '../api/client.js';
import { useDashboard } from '../api/reports.js';
import { ValueColumns, ValueLine } from '../components/report-charts.js';
import { formatMoney, formatQty } from './stock-forms.js';

type Period = (typeof REPORT_PERIODS)[number];

const MOVEMENT_LABELS = { WASTE: 'Merma', EXPIRY: 'Vencimiento' } as Record<string, string>;

/** Tablero de reportes (📦 › 14): stock valorizado, reposición, vencimientos, mermas y rotación. */
export default function ReportsPage() {
  const me = useMe().data;
  const branches = useBranches();
  const [days, setDays] = useState<Period>(30);
  const [branchId, setBranchId] = useState<string | undefined>();
  const dashboard = useDashboard({ days, ...(branchId ? { branchId } : {}) });
  const data = dashboard.data;

  return (
    <Flex vertical gap="large">
      <Flex wrap gap="middle" align="center" justify="space-between">
        <Typography.Title level={2} style={{ margin: 0 }}>
          Reportes
        </Typography.Title>
        <Flex wrap gap="small">
          {me?.branchId ? null : (
            <Select
              aria-label="Sucursal"
              placeholder="Todas las sucursales"
              allowClear
              style={{ minWidth: 200 }}
              value={branchId}
              onChange={(v?: string) => {
                setBranchId(v);
              }}
              options={branches.data?.map((b) => ({ value: b.id, label: b.name })) ?? []}
            />
          )}
          <Segmented<Period>
            aria-label="Período"
            value={days}
            onChange={setDays}
            options={REPORT_PERIODS.map((d) => ({ value: d, label: `${d} días` }))}
          />
        </Flex>
      </Flex>
      {dashboard.isError ? (
        <Alert
          type="error"
          showIcon
          title="No se pudieron cargar los reportes"
          description={errorMessage(dashboard.error)}
        />
      ) : null}
      <Handoff loading={dashboard.isPending} skeleton={<Skeleton active />}>
        {data && <DashboardBody data={data} />}
      </Handoff>
    </Flex>
  );
}

function DashboardBody({ data }: { data: Dashboard }) {
  const openAlerts = ALERT_KINDS.reduce((n, k) => n + data.alerts.open[k], 0);
  return (
    <>
      <Row gutter={[16, 16]}>
        <Col xs={24} sm={12} xl={6}>
          <Card>
            <Statistic title="Stock valorizado" value={formatMoney(data.valuation.total)} />
          </Card>
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <Card>
            <Statistic title="Productos bajo mínimo" value={data.belowMin.length} />
          </Card>
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <Card>
            <Statistic title="Lotes por vencer o vencidos" value={data.expiring.length} />
          </Card>
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <Card>
            <Statistic
              title={`Mermas en ${data.days} días`}
              value={formatMoney(data.waste.total)}
            />
          </Card>
        </Col>
      </Row>

      <Card size="small" title="Alertas">
        <Flex wrap gap="small" align="center">
          {ALERT_KINDS.map((k) => (
            <Tag
              key={k}
              color={
                data.alerts.open[k] > 0 ? (k === 'below_min' ? 'warning' : 'error') : 'default'
              }
            >
              {ALERT_KIND_LABELS[k]}: {data.alerts.open[k]}
            </Tag>
          ))}
          <Typography.Text type="secondary">
            {data.alerts.lastRunAt
              ? `${openAlerts} abiertas · revisadas ${dayjs(data.alerts.lastRunAt).format('DD/MM HH:mm')}`
              : 'El trabajo de alertas todavía no corrió'}
          </Typography.Text>
        </Flex>
      </Card>

      <Card title="Valor del stock por día">
        <ValueLine
          label={`Valor del stock al cierre de cada día, últimos ${data.days} días`}
          data={data.valuation.series.map((p) => ({
            label: dayjs(p.date).format('DD/MM'),
            value: Number(p.value),
          }))}
        />
      </Card>

      <Row gutter={[16, 16]}>
        <Col xs={24} lg={12}>
          <Card title="Valor por categoría" style={{ height: '100%' }}>
            <ValueColumns
              label="Valor del stock por categoría"
              data={data.valuation.byCategory.map((c) => ({
                label: c.category,
                value: Number(c.value),
              }))}
            />
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card title={`Mermas por motivo (${data.days} días)`} style={{ height: '100%' }}>
            <ValueColumns
              label="Valor de las mermas por motivo"
              data={data.waste.byReason.map((w) => ({ label: w.reason, value: Number(w.value) }))}
            />
            <Table
              size="small"
              rowKey={(w) => `${w.type}-${w.reason}`}
              pagination={false}
              dataSource={data.waste.byReason}
              style={{ marginTop: 12 }}
              columns={[
                { title: 'Motivo', dataIndex: 'reason' },
                {
                  title: 'Tipo',
                  dataIndex: 'type',
                  render: (t: string) => MOVEMENT_LABELS[t] ?? t,
                },
                { title: 'Cantidad', dataIndex: 'quantity', align: 'right', render: formatQty },
                { title: 'Valor', dataIndex: 'value', align: 'right', render: formatMoney },
              ]}
            />
          </Card>
        </Col>
      </Row>

      <Card title="Bajo mínimo y sugerencia de compra">
        <ScrollRegion label="Bajo mínimo y sugerencia de compra" minWidth={720}>
          <Table
            size="small"
            rowKey={(r) => `${r.branchId}-${r.productId}`}
            dataSource={data.belowMin}
            pagination={false}
            locale={{ emptyText: 'Nada bajo el mínimo' }}
            columns={[
              { title: 'Producto', render: (_, r) => `${r.productName} (${r.sku})` },
              { title: 'Sucursal', dataIndex: 'branchName' },
              { title: 'Disponible', dataIndex: 'available', align: 'right', render: formatQty },
              { title: 'Mínimo', dataIndex: 'minStock', align: 'right', render: formatQty },
              { title: 'Pedido', dataIndex: 'onOrder', align: 'right', render: formatQty },
              {
                title: 'Sugerido',
                dataIndex: 'suggested',
                align: 'right',
                render: (v: string) => <Typography.Text strong>{formatQty(v)}</Typography.Text>,
              },
            ]}
          />
        </ScrollRegion>
      </Card>

      <Card title="Próximos a vencer">
        <ScrollRegion label="Próximos a vencer" minWidth={720}>
          <Table
            size="small"
            rowKey="lotId"
            dataSource={data.expiring}
            pagination={false}
            locale={{ emptyText: 'Ningún lote vence en los próximos días' }}
            columns={[
              { title: 'Producto', render: (_, r) => `${r.productName} (${r.sku})` },
              { title: 'Lote', dataIndex: 'code' },
              { title: 'Sucursal', dataIndex: 'branchName' },
              {
                title: 'Vence',
                dataIndex: 'expiresOn',
                render: (v: string, r) => (
                  <Flex gap="small" align="center">
                    {dayjs(v).format('DD/MM/YYYY')}
                    <Tag color={r.daysLeft < 0 ? 'error' : r.daysLeft <= 7 ? 'warning' : 'default'}>
                      {r.daysLeft < 0 ? 'Vencido' : r.daysLeft === 0 ? 'Hoy' : `${r.daysLeft} días`}
                    </Tag>
                  </Flex>
                ),
              },
              { title: 'Cantidad', dataIndex: 'onHand', align: 'right', render: formatQty },
              { title: 'Valor', dataIndex: 'value', align: 'right', render: formatMoney },
            ]}
          />
        </ScrollRegion>
      </Card>

      <Card title={`Rotación: más vendidos en ${data.days} días`}>
        <ScrollRegion label="Rotación" minWidth={640}>
          <Table
            size="small"
            rowKey="productId"
            dataSource={data.rotation}
            pagination={false}
            locale={{ emptyText: 'Sin ventas en el período' }}
            columns={[
              { title: 'Producto', render: (_, r) => `${r.productName} (${r.sku})` },
              { title: 'Vendido', dataIndex: 'sold', align: 'right', render: formatQty },
              { title: 'Por día', dataIndex: 'avgDaily', align: 'right', render: formatQty },
              { title: 'Disponible', dataIndex: 'available', align: 'right', render: formatQty },
              {
                title: 'Cobertura',
                dataIndex: 'coverageDays',
                align: 'right',
                render: (v: string | null) =>
                  v === null ? (
                    '—'
                  ) : (
                    <Tag color={Number(v) < 7 ? 'warning' : 'default'}>{formatQty(v)} días</Tag>
                  ),
              },
            ]}
          />
        </ScrollRegion>
      </Card>
    </>
  );
}
