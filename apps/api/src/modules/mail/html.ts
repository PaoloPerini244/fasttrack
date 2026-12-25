const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ESCAPES[ch] ?? ch);
}

/** HTML ya armado (con `html`): no se vuelve a escapar al meterlo en otro. */
export class SafeHtml {
  constructor(readonly value: string) {}
  toString(): string {
    return this.value;
  }
}

type HtmlValue = string | number | SafeHtml | readonly SafeHtml[] | null | undefined;

/**
 * Plantilla que escapa todo lo que se interpola (nombres de productos, proveedores, notas): un dato
 * del negocio nunca se mete como HTML. Para anidar, otra `html` o una lista de ellas.
 */
export function html(strings: TemplateStringsArray, ...values: HtmlValue[]): SafeHtml {
  let out = strings[0] ?? '';
  values.forEach((value, i) => {
    out += render(value) + (strings[i + 1] ?? '');
  });
  return new SafeHtml(out);
}

function render(value: HtmlValue): string {
  if (value === null || value === undefined) return '';
  if (value instanceof SafeHtml) return value.value;
  if (Array.isArray(value)) return value.map((v: SafeHtml) => v.value).join('');
  return escapeHtml(String(value));
}

/** Marco común de los mails: título, cuerpo y pie. Simple, para que se vea bien en cualquier cliente. */
export function mailLayout(title: string, body: SafeHtml): string {
  return html`<!doctype html>
    <html lang="es">
      <head>
        <meta charset="utf-8" />
        <title>${title}</title>
      </head>
      <body
        style="margin:0;padding:24px;background:#f7f7f5;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1f1f1f"
      >
        <div
          style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e6e6e3;border-radius:8px;padding:24px"
        >
          <h1 style="font-size:18px;margin:0 0 16px">${title}</h1>
          ${body}
          <p style="font-size:12px;color:#6b6b6b;margin:24px 0 0">Enviado por Fasttrack.</p>
        </div>
      </body>
    </html>`.value;
}
