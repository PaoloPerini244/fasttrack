import { describe, expect, it, vi } from 'vitest';
import { createWhatsAppClient, WhatsAppApiError } from './client.js';

const config = { phoneNumberId: 'PNID', accessToken: 'TOKEN', graphVersion: 'v27.0' };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('cliente de WhatsApp', () => {
  it('manda una plantilla con sus variables', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(json({ messages: [{ id: 'wamid.T' }] })));
    const client = createWhatsAppClient(config, fetchImpl);
    await client.send(
      { waId: '5493510000000', bsuid: null },
      {
        kind: 'template',
        body: 'x',
        name: 'pedido_actualizado',
        language: 'es_AR',
        params: ['12', 'en camino'],
      },
    );
    const body: unknown = JSON.parse(
      (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string,
    );
    expect(body).toMatchObject({
      type: 'template',
      template: {
        name: 'pedido_actualizado',
        language: { code: 'es_AR' },
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: '12' },
              { type: 'text', text: 'en camino' },
            ],
          },
        ],
      },
    });
  });

  it('descarga un medio en dos pasos, con el token', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        json({
          url: 'https://lookaside.fbsbx.com/whatsapp_business/x',
          mime_type: 'image/png',
          file_size: 3,
        }),
      )
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3])));
    const client = createWhatsAppClient(config, fetchImpl);
    const file = await client.downloadMedia('MEDIA1', 1000);
    expect(file).toEqual({ bytes: Buffer.from([1, 2, 3]), contentType: 'image/png' });
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://graph.facebook.com/v27.0/MEDIA1');
    expect(fetchImpl.mock.calls[1]?.[1]).toMatchObject({
      headers: { Authorization: 'Bearer TOKEN' },
    });
  });

  it('no manda el token a una URL que no es de Meta ni baja archivos muy grandes', async () => {
    const other = vi.fn(() =>
      Promise.resolve(json({ url: 'https://evil.example/x', mime_type: 'image/png' })),
    );
    await expect(createWhatsAppClient(config, other).downloadMedia('M', 1000)).rejects.toThrow(
      /no es de Meta/,
    );
    expect(other).toHaveBeenCalledTimes(1);
    const big = vi.fn(() =>
      Promise.resolve(
        json({ url: 'https://lookaside.fbsbx.com/x', mime_type: 'image/png', file_size: 5000 }),
      ),
    );
    const error = await createWhatsAppClient(config, big)
      .downloadMedia('M', 1000)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WhatsAppApiError);
    expect((error as WhatsAppApiError).status).toBe(413);
  });
});
