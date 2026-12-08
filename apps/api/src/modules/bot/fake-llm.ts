import type Anthropic from '@anthropic-ai/sdk';
import type { LlmClient } from './bot.js';

// LLM falso y determinista para el CI y el E2E del chat web (sin clave de Anthropic): busca lo
// que escribió el cliente, agrega 3 del primer producto (pasa el mínimo de la zona), guarda una
// dirección en la primera zona y pide la confirmación. Nunca corre en producción (lo frena la config).

const usage = {
  input_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
} as Anthropic.Usage;

function message(content: Anthropic.ContentBlock[], stop: Anthropic.StopReason): Anthropic.Message {
  return {
    id: 'msg_fake',
    type: 'message',
    role: 'assistant',
    model: 'fake',
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage,
  } as Anthropic.Message;
}

const text = (body: string) => message([{ type: 'text', text: body, citations: null }], 'end_turn');
const toolUse = (calls: [string, Record<string, unknown>][]) =>
  message(
    calls.map(
      ([name, input], i) =>
        ({ type: 'tool_use', id: `tu_${i}`, name, input }) as Anthropic.ToolUseBlock,
    ),
    'tool_use',
  );

function parse(block: Anthropic.ToolResultBlockParam | undefined): Record<string, unknown> {
  if (typeof block?.content !== 'string') return {};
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
                ['buscar_productos', { texto: asked }],
                ['datos_del_negocio', {}],
              ]),
        );
      }
      const results = last.content.filter(
        (b) => b.type === 'tool_result',
      ) as Anthropic.ToolResultBlockParam[];
      const products = (parse(results[0]).productos ?? []) as { id: string }[];
      const zones = (parse(results[1]).zonas ?? []) as { nombre: string }[];
      if (!products[0] || !zones[0]) {
        return Promise.resolve(text('No encontré ese producto. ¿Probás con otro?'));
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
