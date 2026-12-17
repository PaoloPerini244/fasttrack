import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { parseConfig, parseMailConfig } from '../../config/env.js';
import { resolveRecipient } from './guard.js';
import { escapeHtml, html, mailLayout } from './html.js';
import { createResendMailer, MailSendError, type Mailer } from './mailer.js';
import { deliverMail, MAIL_MAX_ATTEMPTS, type MailStore, type PendingMail } from './queue.js';

const logger = pino({ level: 'silent' });

function fakeFetch(status: number, body: unknown) {
  return vi.fn<typeof fetch>(() => Promise.resolve(new Response(JSON.stringify(body), { status })));
}

const message = { to: 'prov@ejemplo.com', subject: 'Pedido', html: '<p>hola</p>', text: 'hola' };

describe('createResendMailer', () => {
  it('manda el POST a Resend con la clave, el remitente y la clave de idempotencia', async () => {
    const fetchFn = fakeFetch(200, { id: 'abc' });
    const mailer = createResendMailer({ apiKey: 're_x', from: 'F <p@f.dev>' }, fetchFn);
    await expect(mailer.send({ ...message, idempotencyKey: 'mail-1' })).resolves.toEqual({
      id: 'abc',
    });
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('https://api.resend.com/emails');
    const headers = init?.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer re_x');
    expect(headers['idempotency-key']).toBe('mail-1');
    expect(JSON.parse(init?.body as string)).toEqual({
      from: 'F <p@f.dev>',
      to: ['prov@ejemplo.com'],
      subject: 'Pedido',
      html: '<p>hola</p>',
      text: 'hola',
    });
  });

  it('un 422 es permanente; un 429 o un 500 se reintentan', async () => {
    const send = (status: number) =>
      createResendMailer({ apiKey: 'k', from: 'f@f.dev' }, fakeFetch(status, {})).send(message);
    await expect(send(422)).rejects.toMatchObject({ permanent: true });
    await expect(send(429)).rejects.toMatchObject({ permanent: false });
    await expect(send(500)).rejects.toMatchObject({ permanent: false });
  });
});

describe('html', () => {
  it('escapa lo interpolado y no lo ya armado', () => {
    const name = '<script>alert("x")</script> & Cía';
    const row = html`<li>${name}</li>`;
    // Prettier formatea las plantillas `html`: se compara sin los espacios entre etiquetas.
    expect(
      html`<ul>
        ${[row]}
      </ul>`.value.replace(/>\s+</g, '><'),
    ).toBe('<ul><li>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; Cía</li></ul>');
    expect(escapeHtml(`'`)).toBe('&#39;');
    expect(mailLayout('A <b>', html`<p>x</p>`)).toContain(
      '<h1 style="font-size:18px;margin:0 0 16px">A &lt;b&gt;</h1>',
    );
  });
});

describe('resolveRecipient (guardia de la demo)', () => {
  const base = { to: 'prov@real.com', demoTo: 'yo@mio.com', sentToday: 0, dailyMax: 3 };

  it('fuera de la demo va al destinatario real', () => {
    expect(resolveRecipient({ ...base, isDemo: false, sentToday: 99 })).toEqual({
      ok: true,
      to: 'prov@real.com',
    });
  });

  it('en la demo va al visitante anotado, también sin MAIL_DEMO_TO', () => {
    const visitor = { ...base, to: 'visita@test.com', isDemo: true, isDemoRecipient: true };
    expect(resolveRecipient(visitor)).toEqual({ ok: true, to: 'visita@test.com' });
    expect(resolveRecipient({ ...visitor, demoTo: undefined }).ok).toBe(true);
    expect(resolveRecipient({ ...visitor, sentToday: 3 }).ok).toBe(false);
  });

  it('en la demo, lo que no es de un visitante va a MAIL_DEMO_TO', () => {
    expect(resolveRecipient({ ...base, isDemo: true })).toEqual({ ok: true, to: 'yo@mio.com' });
  });

  it('en la demo sin MAIL_DEMO_TO no sale', () => {
    expect(resolveRecipient({ ...base, isDemo: true, demoTo: undefined }).ok).toBe(false);
  });

  it('en la demo frena al llegar al tope diario', () => {
    expect(resolveRecipient({ ...base, isDemo: true, sentToday: 2 }).ok).toBe(true);
    expect(resolveRecipient({ ...base, isDemo: true, sentToday: 3 })).toEqual({
      ok: false,
      reason: 'demo: tope diario de 3 mails',
    });
  });
});

function memoryStore(mail: PendingMail, sentToday = 0) {
  const state = { ...mail, sentTo: null as string | null, error: null as string | null };
  const store: MailStore = {
    load: (id) => Promise.resolve(id === state.id ? { ...state } : undefined),
    countSentToday: () => Promise.resolve(sentToday),
    isDemoRecipient: () => Promise.resolve(false),
    markSent: (_id, sentTo) => {
      Object.assign(state, { status: 'sent', sentTo, attempts: state.attempts + 1 });
      return Promise.resolve();
    },
    markBlocked: (_id, reason) => {
      Object.assign(state, { status: 'blocked', error: reason });
      return Promise.resolve();
    },
    markAttempt: (_id, error, failed) => {
      Object.assign(state, { error, attempts: state.attempts + 1 });
      if (failed) state.status = 'failed';
      return Promise.resolve();
    },
  };
  return { store, state };
}

const pending: PendingMail = {
  id: 'm1',
  tenantSlug: 'demo',
  status: 'queued',
  to: 'proveedor@real.com',
  subject: 'Pedido',
  html: '<p>x</p>',
  text: 'x',
  attempts: 0,
};

function recordingMailer(fail?: Error): Mailer & { sent: string[] } {
  const sent: string[] = [];
  return {
    sent,
    send: (m) => (fail ? Promise.reject(fail) : (sent.push(m.to), Promise.resolve({ id: 'p1' }))),
  };
}

const config = { MAIL_DEMO_TO: 'yo@mio.com', MAIL_DEMO_DAILY_MAX: 2 };

describe('deliverMail', () => {
  it('en la demo nunca le escribe al proveedor', async () => {
    const { store, state } = memoryStore(pending);
    const mailer = recordingMailer();
    await expect(
      deliverMail({ store, mailer, config, demoTenantSlug: 'demo', logger }, 'm1'),
    ).resolves.toBe('sent');
    expect(mailer.sent).toEqual(['yo@mio.com']);
    expect(state.sentTo).toBe('yo@mio.com');
  });

  it('en otro negocio va al proveedor', async () => {
    const { store } = memoryStore({ ...pending, tenantSlug: 'almacen' });
    const mailer = recordingMailer();
    await deliverMail({ store, mailer, config, demoTenantSlug: 'demo', logger }, 'm1');
    expect(mailer.sent).toEqual(['proveedor@real.com']);
  });

  it('con el tope del día cumplido queda frenado sin llamar al proveedor', async () => {
    const { store, state } = memoryStore(pending, 2);
    const mailer = recordingMailer();
    await expect(
      deliverMail({ store, mailer, config, demoTenantSlug: 'demo', logger }, 'm1'),
    ).resolves.toBe('blocked');
    expect(mailer.sent).toEqual([]);
    expect(state.status).toBe('blocked');
  });

  it('no manda dos veces uno ya enviado', async () => {
    const { store } = memoryStore({ ...pending, status: 'sent' });
    const mailer = recordingMailer();
    await expect(
      deliverMail({ store, mailer, config, demoTenantSlug: 'demo', logger }, 'm1'),
    ).resolves.toBe('skipped');
    expect(mailer.sent).toEqual([]);
  });

  it('un error transitorio se relanza para reintentar; el último intento queda failed', async () => {
    const transient = new MailSendError('Resend respondió 500', false);
    const first = memoryStore(pending);
    await expect(
      deliverMail(
        {
          store: first.store,
          mailer: recordingMailer(transient),
          config,
          demoTenantSlug: 'demo',
          logger,
        },
        'm1',
      ),
    ).rejects.toBe(transient);
    expect(first.state).toMatchObject({ status: 'queued', attempts: 1 });

    const last = memoryStore({ ...pending, attempts: MAIL_MAX_ATTEMPTS - 1 });
    await expect(
      deliverMail(
        {
          store: last.store,
          mailer: recordingMailer(transient),
          config,
          demoTenantSlug: 'demo',
          logger,
        },
        'm1',
      ),
    ).resolves.toBe('failed');
    expect(last.state.status).toBe('failed');
  });

  it('un error permanente no se reintenta', async () => {
    const { store, state } = memoryStore(pending);
    const mailer = recordingMailer(new MailSendError('Resend respondió 422', true));
    await expect(
      deliverMail({ store, mailer, config, demoTenantSlug: 'demo', logger }, 'm1'),
    ).resolves.toBe('failed');
    expect(state.status).toBe('failed');
  });
});

describe('configuración de mails', () => {
  it('console por defecto y resend exige la clave', () => {
    expect(parseMailConfig({}).MAIL_PROVIDER).toBe('console');
    expect(() => parseMailConfig({ MAIL_PROVIDER: 'resend' })).toThrow(/RESEND_API_KEY/);
    expect(() =>
      parseConfig({ DATABASE_URL: 'postgres://u:p@h/db', MAIL_PROVIDER: 'resend' }),
    ).toThrow(/RESEND_API_KEY/);
  });
});
