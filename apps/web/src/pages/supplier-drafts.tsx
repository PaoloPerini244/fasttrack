import { RECEIPT_ISSUES, type SupplierReceipt } from '@fasttrack/shared';
import { App, Button, Card, Empty, Flex, List, Tag, Typography } from 'antd';
import { QueryError } from '../components/query-handoff.js';
import { confirmHold, ProgressButton } from '../craft/index.js';
import dayjs from 'dayjs';
import { errorMessage } from '../api/client.js';
import { useResolveDraft, useSupplierDrafts } from '../api/operations.js';

const label = (n: number) => `OC-${String(n).padStart(5, '0')}`;
const issueLabel = (i: string) => (RECEIPT_ISSUES as Record<string, string | undefined>)[i] ?? i;

/** Se confirma tal cual solo si hay orden y cada línea tiene su producto; si no, se carga a mano. */
function confirmable(d: SupplierReceipt) {
  return d.orderId !== null && d.lines.every((l) => l.productId !== null);
}

/**
 * Borradores de recepción que dejó un mensaje del proveedor con diferencias (Hito 8.5): se
 * confirman con un botón o se descartan y se recibe la orden a mano.
 */
export function SupplierDrafts({ canReceive }: { canReceive: boolean }) {
  const drafts = useSupplierDrafts();
  const resolve = useResolveDraft();
  const { message, modal } = App.useApp();
  if (drafts.isError && !drafts.data) return <QueryError query={drafts} />;
  if (!drafts.data?.length) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={drafts.isPending ? 'Cargando' : 'No hay recepciones por revisar'}
      />
    );
  }

  const run = (d: SupplierReceipt, confirm: boolean) => {
    resolve.mutate(
      {
        id: d.id,
        ...(confirm && d.orderId
          ? {
              confirm: {
                orderId: d.orderId,
                lines: d.lines.map((l) => ({
                  ...(l.orderLineId ? { orderLineId: l.orderLineId } : {}),
                  productId: l.productId ?? '',
                  quantity: l.quantity,
                  damaged: 0,
                  ...(l.unitCost !== null ? { unitCost: l.unitCost } : {}),
                  ...(l.lotCode ? { lotCode: l.lotCode } : {}),
                  ...(l.expiresOn ? { expiresOn: l.expiresOn } : {}),
                })),
              },
            }
          : {}),
      },
      {
        onSuccess: () =>
          void message.success(confirm ? 'Recepción registrada' : 'Borrador descartado'),
        onError: (e) => void message.error(errorMessage(e)),
      },
    );
  };

  return (
    <Card title="Recepciones por revisar" size="small">
      <List
        dataSource={drafts.data}
        renderItem={(d) => (
          <List.Item
            actions={
              canReceive
                ? [
                    <ProgressButton
                      key="ok"
                      type="primary"
                      disabled={!confirmable(d)}
                      busy={resolve.isPending}
                      onClick={() => {
                        run(d, true);
                      }}
                    >
                      Confirmar
                    </ProgressButton>,
                    <Button
                      key="no"
                      danger
                      onClick={() => {
                        confirmHold(modal, {
                          title: `¿Descartar la recepción de ${d.supplierName}?`,
                          content: 'No se registra nada en el stock.',
                          okText: 'Descartar',
                          onConfirm: () => {
                            run(d, false);
                          },
                        });
                      }}
                    >
                      Descartar
                    </Button>,
                  ]
                : []
            }
          >
            <Flex vertical gap={4} style={{ minWidth: 0 }}>
              <Typography.Text strong>
                {d.supplierName} · {d.orderNumber ? label(d.orderNumber) : 'sin orden'} · MCP ·{' '}
                {dayjs(d.createdAt).format('DD/MM HH:mm')}
              </Typography.Text>
              <Flex gap={4} wrap>
                {d.issues.map((i) => (
                  <Tag key={i} color="warning">
                    {issueLabel(i)}
                  </Tag>
                ))}
              </Flex>
              {d.lines.map((l, n) => (
                <Typography.Text key={n} {...(l.issues.length ? { type: 'warning' as const } : {})}>
                  {l.quantity} × {l.productName ?? l.text}
                  {l.unitCost !== null ? ` a $${l.unitCost}` : ''}
                  {l.issues.length ? ` (${l.issues.map(issueLabel).join(', ')})` : ''}
                </Typography.Text>
              ))}
              <Typography.Paragraph
                type="secondary"
                ellipsis={{ rows: 2, expandable: true }}
                style={{ margin: 0 }}
              >
                «{d.sourceText}»
              </Typography.Paragraph>
            </Flex>
          </List.Item>
        )}
      />
    </Card>
  );
}
