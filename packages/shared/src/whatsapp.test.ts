import { describe, expect, it } from 'vitest';
import {
  extractWebhook,
  nextOutboundStatus,
  signWebhookBody,
  verifySubscription,
  verifyWebhookSignature,
  webhookPayloadSchema,
  withinServiceWindow,
} from './whatsapp.ts';

const SECRET = 'secreto-de-la-app';
const BODY = '{"object":"whatsapp_business_account","entry":[]}';

describe('firma del webhook', () => {
  it('acepta la firma correcta sobre el cuerpo crudo', async () => {
    const header = await signWebhookBody(BODY, SECRET);
    expect(await verifyWebhookSignature(BODY, header, SECRET)).toBe(true);
    expect(await verifyWebhookSignature(new TextEncoder().encode(BODY), header, SECRET)).toBe(true);
  });

  it('acepta el hex en mayúsculas', async () => {
    const header = await signWebhookBody(BODY, SECRET);
    const upper = `sha256=${header.slice(7).toUpperCase()}`;
    expect(await verifyWebhookSignature(BODY, upper, SECRET)).toBe(true);
  });

  it('rechaza un cuerpo alterado, aunque sea solo el formato', async () => {
    const header = await signWebhookBody(BODY, SECRET);
    expect(await verifyWebhookSignature(BODY.replace('[]', '[ ]'), header, SECRET)).toBe(false);
  });

  it('rechaza otro secreto, sin encabezado, sin prefijo o con el secreto vacío', async () => {
    const header = await signWebhookBody(BODY, SECRET);
    expect(await verifyWebhookSignature(BODY, header, 'otro')).toBe(false);
    expect(await verifyWebhookSignature(BODY, undefined, SECRET)).toBe(false);
    expect(await verifyWebhookSignature(BODY, header.slice(7), SECRET)).toBe(false);
    expect(await verifyWebhookSignature(BODY, header, '')).toBe(false);
  });
});

describe('verificación GET', () => {
  const query = { 'hub.mode': 'subscribe', 'hub.verify_token': 'tok', 'hub.challenge': '123' };

  it('devuelve el challenge con el token correcto', () => {
    expect(verifySubscription(query, 'tok')).toBe('123');
  });

  it('rechaza token incorrecto, otro modo o token vacío', () => {
    expect(verifySubscription(query, 'otro')).toBeNull();
    expect(verifySubscription({ ...query, 'hub.mode': 'unsubscribe' }, 'tok')).toBeNull();
    expect(verifySubscription({ ...query, 'hub.verify_token': '' }, '')).toBeNull();
  });
});

const payload = (value: object) =>
  webhookPayloadSchema.parse({
    object: 'whatsapp_business_account',
    entry: [{ id: 'WABA', changes: [{ field: 'messages', value }] }],
  });
const metadata = { display_phone_number: '15550000000', phone_number_id: 'PNID' };

describe('extractWebhook', () => {
  it('lee texto, nombre, teléfono y BSUID', () => {
    const { messages, statuses } = extractWebhook(
      payload({
        metadata,
        contacts: [{ profile: { name: 'Ana' }, wa_id: '5491155550000', user_id: 'AR.123' }],
        messages: [
          {
            from: '5491155550000',
            id: 'wamid.1',
            timestamp: '1700000000',
            type: 'text',
            text: { body: 'Hola' },
          },
        ],
      }),
    );
    expect(statuses).toEqual([]);
    expect(messages).toEqual([
      expect.objectContaining({
        phoneNumberId: 'PNID',
        wamid: 'wamid.1',
        waId: '5491155550000',
        bsuid: 'AR.123',
        name: 'Ana',
        kind: 'text',
        body: 'Hola',
        sentAt: new Date(1_700_000_000_000),
      }),
    ]);
  });

  it('identifica solo por BSUID si no viene el teléfono', () => {
    const { messages } = extractWebhook(
      payload({
        metadata,
        contacts: [{ user_id: 'AR.9' }],
        messages: [
          {
            from_user_id: 'AR.9',
            id: 'wamid.2',
            timestamp: '1',
            type: 'text',
            text: { body: 'x' },
          },
        ],
      }),
    );
    expect(messages[0]).toMatchObject({ waId: null, bsuid: 'AR.9' });
  });

  it('lee imágenes y PDF con el id del medio (comprobantes)', () => {
    const { messages } = extractWebhook(
      payload({
        metadata,
        messages: [
          {
            from: '1',
            id: 'wamid.5',
            timestamp: '1',
            type: 'image',
            image: { id: 'MEDIA1', mime_type: 'image/jpeg', caption: 'pago' },
          },
          {
            from: '1',
            id: 'wamid.6',
            timestamp: '1',
            type: 'document',
            document: { id: 'MEDIA2', mime_type: 'application/pdf', filename: 'c.pdf' },
          },
          // Sin tipo de archivo no se puede tratar como comprobante.
          { from: '1', id: 'wamid.7', timestamp: '1', type: 'image', image: { id: 'm' } },
        ],
      }),
    );
    expect(messages.map((m) => [m.kind, m.body, m.media])).toEqual([
      ['image', 'pago', { id: 'MEDIA1', mimeType: 'image/jpeg' }],
      ['document', null, { id: 'MEDIA2', mimeType: 'application/pdf' }],
      ['other', null, null],
    ]);
  });

  it('lee la respuesta de un botón y marca lo demás como «other»', () => {
    const { messages } = extractWebhook(
      payload({
        metadata,
        messages: [
          {
            from: '1',
            id: 'wamid.3',
            timestamp: '1',
            type: 'interactive',
            interactive: { type: 'button_reply', button_reply: { id: 'si', title: 'Sí' } },
          },
          { from: '1', id: 'wamid.4', timestamp: '1', type: 'sticker', sticker: { id: 'm' } },
        ],
      }),
    );
    expect(messages.map((m) => [m.kind, m.body, m.choice])).toEqual([
      ['button_reply', 'Sí', 'si'],
      ['other', null, null],
    ]);
  });

  it('lee estados, pasa «played» a «read» e ignora los desconocidos', () => {
    const { statuses } = extractWebhook(
      payload({
        metadata,
        statuses: [
          { id: 'wamid.o1', status: 'delivered', timestamp: '2', recipient_id: '1' },
          { id: 'wamid.o2', status: 'failed', timestamp: '3', errors: [{ code: 131047 }] },
          { id: 'wamid.o3', status: 'played', timestamp: '4' },
          { id: 'wamid.o4', status: 'deleted', timestamp: '5' },
        ],
      }),
    );
    expect(statuses.map((s) => [s.wamid, s.status, s.errorCode])).toEqual([
      ['wamid.o1', 'delivered', null],
      ['wamid.o2', 'failed', 131047],
      ['wamid.o3', 'read', null],
    ]);
  });

  it('ignora otros campos del webhook', () => {
    const parsed = webhookPayloadSchema.parse({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ field: 'account_update', value: { event: 'X' } }] }],
    });
    expect(extractWebhook(parsed)).toEqual({ messages: [], statuses: [] });
  });
});

describe('estados de salientes', () => {
  it('solo avanza', () => {
    expect(nextOutboundStatus('accepted', 'sent')).toBe('sent');
    expect(nextOutboundStatus('read', 'delivered')).toBe('read');
    expect(nextOutboundStatus('delivered', 'sent')).toBe('delivered');
  });

  it('«failed» vale solo antes de entregarse', () => {
    expect(nextOutboundStatus('sent', 'failed')).toBe('failed');
    expect(nextOutboundStatus('delivered', 'failed')).toBe('delivered');
    expect(nextOutboundStatus('failed', 'sent')).toBe('failed');
  });
});

describe('ventana de 24 h', () => {
  const now = new Date('2026-12-06T12:00:00Z');
  it('abierta hasta 24 h después del último mensaje del cliente', () => {
    expect(withinServiceWindow(new Date('2026-12-05T12:00:01Z'), now)).toBe(true);
    expect(withinServiceWindow(new Date('2026-12-05T12:00:00Z'), now)).toBe(false);
    expect(withinServiceWindow(null, now)).toBe(false);
  });
});
