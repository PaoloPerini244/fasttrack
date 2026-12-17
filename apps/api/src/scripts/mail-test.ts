// Prueba de mails (Hito R3): manda un mail de prueba con el proveedor configurado, sin pasar por la
// base ni la cola. Con MAIL_PROVIDER=resend sale de verdad desde MAIL_FROM.
//
//   pnpm mail:test [--to casilla@ejemplo.com]   (sin --to, a MAIL_DEMO_TO)
//
// Lee el `.env` de la carpeta (o las variables del entorno). La clave está en 🔑 Claves › Resend.
import { parseArgs } from 'node:util';
import { loadDotenv, parseMailConfig } from '../config/env.js';
import { createLogger } from '../logger.js';
import { html, mailLayout } from '../modules/mail/html.js';
import { createMailer } from '../modules/mail/mailer.js';

const { values: args } = parseArgs({ options: { to: { type: 'string' } } });

loadDotenv();
const config = parseMailConfig(process.env);
const to = args.to ?? config.MAIL_DEMO_TO;
if (!to) throw new Error('Falta --to (o MAIL_DEMO_TO)');

const logger = createLogger({ LOG_LEVEL: 'info', NODE_ENV: 'development' });
const sentAt = new Date().toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' });
const { id } = await createMailer(config, logger).send({
  to,
  subject: 'Fasttrack · mail de prueba',
  html: mailLayout(
    'Mail de prueba',
    html`<p>
        Si llegó, los pedidos automáticos a proveedores pueden salir desde
        <strong>${config.MAIL_FROM}</strong>.
      </p>
      <p style="color:#6b6b6b">Enviado el ${sentAt}.</p>`,
  ),
  text: `Mail de prueba de Fasttrack.\nSi llegó, los pedidos automáticos a proveedores pueden salir desde ${config.MAIL_FROM}.\nEnviado el ${sentAt}.`,
});
console.log(
  `Mail ${config.MAIL_PROVIDER === 'resend' ? 'enviado' : 'escrito en el log (console)'} a ${to} · id ${id}`,
);
