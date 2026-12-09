import type {
  LlmClient,
  LlmResponse,
  LlmStopReason,
  LlmTextBlock,
  LlmToolResultBlock,
  LlmToolUseBlock,
} from './llm.js';

// LLM falso y determinista para el CI y el E2E del chat web (sin clave de la IA): busca lo
// que escribió el cliente, agrega 3 del primer producto (pasa el mínimo de la zona), guarda una
// dirección en la primera zona y pide la confirmación; si el cliente dice «retiro», lo deja para
// retirar el primer día posible. Nunca corre en producción (lo frena la config).

const usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 };

/** Las líneas «[Hoy: …]» y «[Estado: …]» que agrega el sistema al mensaje del cliente. */
const SYSTEM_LINES = /^(?:\[(?:Hoy|Estado):[^\]]*\]\n)+/;

function message(content: (LlmTextBlock | LlmToolUseBlock)[], stop: LlmStopReason): LlmResponse {
  return { model: 'fake', content, stop_reason: stop, usage };
}

const text = (body: string) => message([{ type: 'text', text: body }], 'end_turn');
const toolUse = (calls: [string, Record<string, unknown>][]) =>
  message(
    calls.map(([name, input], i) => ({ type: 'tool_use', id: `tu_${i}`, name, input })),
    'tool_use',
  );

function parse(block: LlmToolResultBlock | undefined): Record<string, unknown> {
  if (!block) return {};
  return JSON.parse(block.content) as Record<string, unknown>;
}

export function createFakeLlm(): LlmClient {
  return {
    create(params) {
      const last = params.messages.at(-1);
      if (!last || typeof last.content === 'string' || params.tool_choice?.type === 'none') {
        const asked = typeof last?.content === 'string' ? last.content : '';
        return Promise.resolve(
          params.tool_choice?.type === 'none'
            ? text('No encontré ese producto. ¿Probás con otro?')
            : toolUse([
                [
                  'buscar_productos',
                  {
                    texto: asked
                      .replace(SYSTEM_LINES, '')
                      // «Pedir» del catálogo: «quiero N <producto>».
                      .replace(/^quiero\s+[\d.,]+\s+/i, '')
                      .replace(/[,.]?\s*(?:(?:la|lo|para)\s+)?retir\w*/gi, '')
                      .trim(),
                  },
                ],
                ['datos_del_negocio', {}],
                ['opciones_de_entrega', {}],
              ]),
        );
      }
      const results = last.content.filter((b): b is LlmToolResultBlock => b.type === 'tool_result');
      const products = (parse(results[0]).productos ?? []) as { id: string }[];
      const zones = (parse(results[1]).zonas ?? []) as { nombre: string }[];
      const days = (parse(results[2]).dias ?? []) as { fecha: string }[];
      if (!products[0] || !zones[0]) {
        return Promise.resolve(text('No encontré ese producto. ¿Probás con otro?'));
      }
      const said = params.messages.findLast(
        (m) => m.role === 'user' && typeof m.content === 'string',
      );
      if (
        typeof said?.content === 'string' &&
        /retir/i.test(said.content.replace(SYSTEM_LINES, '')) &&
        days[0]
      ) {
        return Promise.resolve(
          toolUse([
            ['agregar_al_carrito', { producto_id: products[0].id, cantidad: 1 }],
            ['elegir_entrega', { modo: 'retiro', fecha: days[0].fecha, direccion: '' }],
            ['pedir_confirmacion', {}],
          ]),
        );
      }
      return Promise.resolve(
        toolUse([
          ['agregar_al_carrito', { producto_id: products[0].id, cantidad: 3 }],
          ['guardar_direccion', { direccion: `Calle Falsa 123, ${zones[0].nombre}` }],
          ['pedir_confirmacion', {}],
        ]),
      );
    },
  };
}
