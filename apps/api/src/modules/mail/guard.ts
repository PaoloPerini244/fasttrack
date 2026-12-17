export type RecipientDecision = { ok: true; to: string } | { ok: false; reason: string };

/**
 * Guardia de la demo: en el negocio de la demo el mail nunca va al destinatario real (un proveedor
 * de verdad) sino a `demoTo`, y hay un tope de mails por día. Sin `demoTo`, no sale nada.
 */
export function resolveRecipient(input: {
  isDemo: boolean;
  to: string;
  demoTo: string | undefined;
  sentToday: number;
  dailyMax: number;
}): RecipientDecision {
  if (!input.isDemo) return { ok: true, to: input.to };
  if (!input.demoTo) return { ok: false, reason: 'demo sin MAIL_DEMO_TO' };
  if (input.sentToday >= input.dailyMax) {
    return { ok: false, reason: `demo: tope diario de ${input.dailyMax} mails` };
  }
  return { ok: true, to: input.demoTo };
}
