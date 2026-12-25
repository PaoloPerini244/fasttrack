export type RecipientDecision = { ok: true; to: string } | { ok: false; reason: string };

/**
 * Guardia de la demo: en el negocio de la demo el mail solo va a un visitante anotado
 * (`demo_mail_recipients`) o a `demoTo`; cualquier otro destinatario (un proveedor de verdad) se
 * cambia por `demoTo`, y hay un tope de mails por día. Sin `demoTo` ni visitante, no sale nada.
 */
export function resolveRecipient(input: {
  isDemo: boolean;
  to: string;
  demoTo: string | undefined;
  /** El destinatario es un visitante de la demo anotado (y no se dio de baja). */
  isDemoRecipient?: boolean;
  sentToday: number;
  dailyMax: number;
}): RecipientDecision {
  if (!input.isDemo) return { ok: true, to: input.to };
  if (input.sentToday >= input.dailyMax) {
    return { ok: false, reason: `demo: tope diario de ${input.dailyMax} mails` };
  }
  if (input.isDemoRecipient) return { ok: true, to: input.to };
  if (!input.demoTo) return { ok: false, reason: 'demo sin MAIL_DEMO_TO' };
  return { ok: true, to: input.demoTo };
}
