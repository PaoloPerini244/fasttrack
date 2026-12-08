import { withinServiceWindow } from '@fasttrack/shared';
import type { Logger } from 'pino';
import type { Db } from '../../db/index.js';
import type { OrderStatus } from '../../db/types.js';
import { WhatsAppApiError, type OutboundContent, type WhatsAppClient } from '../whatsapp/client.js';
import { STATUS_LABEL } from './lifecycle.js';

// Bandeja de salida de `order_events`: cada evento sin avisar se manda una sola vez. Dentro de la
// ventana de 24 h va como texto; fuera, con la plantilla de utilidad aprobada (💬 › Reglas de
// WhatsApp). Errores transitorios: queda para la próxima vuelta; los demás, se da por fallado.

export interface NotifyDeps {
  db: Db;
  client: WhatsAppClient;
  logger: Logger;
  template: { name: string; language: string };
  now?: () => Date;
}

export function orderUpdateText(
  status: OrderStatus,
  number: number,
  note: string | null,
): string | null {
  switch (status) {
    case 'paid':
      return `¡Pago confirmado! Tu pedido *#${number}* ya está pagado. Te avisamos cuando salga.`;
    case 'preparing':
      return `Estamos preparando tu pedido *#${number}*.`;
    case 'on_the_way':
      return `Tu pedido *#${number}* está en camino.`;
    case 'delivered':
      return `Tu pedido *#${number}* fue entregado. ¡Gracias por tu compra!`;
    case 'cancelled':
      return `Cancelamos tu pedido *#${number}*${note ? `: ${note}` : '.'} Si ya pagaste, te devolvemos el dinero.`;
    case 'confirmed': {
      // Extender y Reactivar desde el panel (Reservados) dejan el día nuevo en la nota.
      const day = /^(?:Nuevo día:|Reactivada para) (\d{4})-(\d{2})-(\d{2})$/.exec(note ?? '');
      if (day) {
        return `Tu reserva *#${number}* quedó para el ${day[3]}/${day[2]}. Te la guardamos hasta el cierre de ese día.`;
      }
      return `No pudimos validar el comprobante del pedido *#${number}*${note ? ` (${note})` : ''}. Mandanos otro por acá y te guardamos los productos un rato más.`;
    }
    case 'expired':
      return `Tu pedido *#${number}* venció porque no recibimos el pago. Si querés, armamos otro.`;
    default:
      return null;
  }
}

async function claim(db: Db, eventId: string) {
  return db.transaction().execute(async (trx) => {
    const event = await trx
      .selectFrom('order_events as e')
      .innerJoin('orders as o', 'o.id', 'e.order_id')
      .innerJoin('customers as c', 'c.id', 'o.customer_id')
      .select([
        'e.id',
        'e.tenant_id',
        'e.status',
        'e.note',
        'e.message_id',
        'o.number',
        'c.id as customer_id',
        'c.wa_id',
        'c.bsuid',
      ])
      .where('e.id', '=', eventId)
      .where('e.notified_at', 'is', null)
      .forUpdate('e')
      .skipLocked()
      .executeTakeFirst();
    if (!event) return undefined;
    const conversation = await trx
      .selectFrom('conversations')
      .select(['id', 'last_inbound_at'])
      .where('tenant_id', '=', event.tenant_id)
      .where('customer_id', '=', event.customer_id)
      .orderBy('last_inbound_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    const body = orderUpdateText(event.status, event.number, event.note);
    // Los clientes del chat web («Probá el bot») no tienen WhatsApp: no se les avisa.
    if (!conversation || !body || event.bsuid?.startsWith('web:')) {
      await trx
        .updateTable('order_events')
        .set({ notified_at: new Date() })
        .where('id', '=', event.id)
        .execute();
      return undefined;
    }
    let messageId = event.message_id;
    if (!messageId) {
      const inserted = await trx
        .insertInto('messages')
        .values({
          tenant_id: event.tenant_id,
          conversation_id: conversation.id,
          direction: 'out',
          kind: 'text',
          body,
          payload: JSON.stringify({ orderEvent: event.id }),
          status: 'pending',
          purpose: 'order_update',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      messageId = inserted.id;
      await trx
        .updateTable('order_events')
        .set({ message_id: messageId })
        .where('id', '=', event.id)
        .execute();
    }
    return { ...event, messageId, body, conversation };
  });
}

/** Una vuelta de la bandeja: devuelve cuántos avisos salieron. */
export async function notifyOrderEvents(deps: NotifyDeps, batch = 20): Promise<number> {
  const { db, client } = deps;
  const due = await db
    .selectFrom('order_events')
    .select('id')
    .where('notified_at', 'is', null)
    .orderBy('created_at')
    .limit(batch)
    .execute();
  let sent = 0;
  for (const { id } of due) {
    const event = await claim(db, id);
    if (!event) continue;
    const now = deps.now?.() ?? new Date();
    const content: OutboundContent = withinServiceWindow(event.conversation.last_inbound_at, now)
      ? { kind: 'text', body: event.body }
      : {
          kind: 'template',
          body: event.body,
          name: deps.template.name,
          language: deps.template.language,
          params: [String(event.number), STATUS_LABEL[event.status]],
        };
    try {
      const wamid = await client.send({ waId: event.wa_id, bsuid: event.bsuid }, content);
      await db
        .updateTable('messages')
        .set({
          status: 'accepted',
          status_at: now,
          wamid,
          sent_at: now,
          kind: content.kind,
          payload: JSON.stringify(content),
        })
        .where('id', '=', event.messageId)
        .execute();
      sent += 1;
    } catch (error) {
      if (!(error instanceof WhatsAppApiError) || error.transient) {
        deps.logger.warn({ err: error, eventId: id }, 'Aviso de pedido: se reintenta');
        continue;
      }
      await db
        .updateTable('messages')
        .set({
          status: 'failed',
          status_at: now,
          error: JSON.stringify({ status: error.status, code: error.code, message: error.message }),
        })
        .where('id', '=', event.messageId)
        .execute();
    }
    await db
      .updateTable('order_events')
      .set({ notified_at: now })
      .where('id', '=', event.id)
      .execute();
  }
  return sent;
}

/** El worker recorre la bandeja cada pocos segundos (pg-boss no baja de un minuto con cron). */
export function startOrderNotifier(deps: NotifyDeps, everyMs = 3000): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    notifyOrderEvents(deps)
      .catch((err: unknown) => {
        deps.logger.error({ err }, 'Avisos de pedidos');
      })
      .finally(() => {
        running = false;
      });
  }, everyMs);
  return () => {
    clearInterval(timer);
  };
}
