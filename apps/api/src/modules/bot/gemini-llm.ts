import type Anthropic from '@anthropic-ai/sdk';
import type { LlmClient } from './bot.js';

// Gemini detrás de la misma interfaz que Claude: traduce el formato de mensajes de Anthropic al de
// `generateContent` (REST, sin SDK) y la respuesta de vuelta. El bot, los comprobantes y la
// recepción del proveedor no se enteran del cambio (🔌 Servicios externos › Google Gemini).
//
// Gemini 3 exige devolver la `thoughtSignature` de cada llamada a herramienta en la vuelta
// siguiente (si no, 400): viaja pegada al bloque `tool_use`, que el bot reenvía tal cual.

const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const NO_TOOLS = '(Sistema: no quedan herramientas. Respondé al cliente solo con texto.)';

type Part = Record<string, unknown>;
interface Content {
  role: 'user' | 'model';
  parts: Part[];
}
interface GeminiResponse {
  candidates?: { content?: { parts?: Part[] }; finishReason?: string }[];
  usageMetadata?: {
    promptTokenCount?: number;
    cachedContentTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
  modelVersion?: string;
  responseId?: string;
}

/** Bloque de Anthropic con la firma de Gemini (campo propio, el SDK no lo conoce). */
type Signed = { thought_signature?: string };

export interface GeminiOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export class GeminiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(`Gemini ${status}: ${message}`);
  }
}

function toParts(
  content: Anthropic.MessageParam['content'],
  toolNames: Map<string, string>,
): Part[] {
  if (typeof content === 'string') return [{ text: content }];
  return content.flatMap((block): Part[] => {
    const signature = (block as Signed).thought_signature;
    const signed = signature ? { thoughtSignature: signature } : {};
    switch (block.type) {
      case 'text':
        return [{ text: block.text, ...signed }];
      case 'image':
      case 'document':
        if (block.source.type !== 'base64') throw new Error(`Gemini: fuente ${block.source.type}`);
        return [{ inlineData: { mimeType: block.source.media_type, data: block.source.data } }];
      case 'tool_use':
        toolNames.set(block.id, block.name);
        return [{ functionCall: { id: block.id, name: block.name, args: block.input }, ...signed }];
      case 'tool_result': {
        const result =
          typeof block.content === 'string'
            ? block.content
            : (block.content ?? [])
                .filter((b) => b.type === 'text')
                .map((b) => b.text)
                .join('\n');
        return [
          {
            functionResponse: {
              id: block.tool_use_id,
              name: toolNames.get(block.tool_use_id) ?? 'unknown',
              response: block.is_error ? { error: result } : { result },
            },
          },
        ];
      }
      default:
        throw new Error(`Gemini: bloque ${block.type} sin traducir`);
    }
  });
}

function toolConfig(choice: Anthropic.ToolChoice | undefined) {
  switch (choice?.type) {
    case 'none':
      return { mode: 'NONE' };
    case 'any':
      return { mode: 'ANY' };
    case 'tool':
      return { mode: 'ANY', allowedFunctionNames: [choice.name] };
    default:
      return { mode: 'AUTO' };
  }
}

/** Arma el cuerpo de `generateContent` desde los parámetros de Anthropic. */
export function toGeminiRequest(params: Anthropic.MessageCreateParamsNonStreaming) {
  const toolNames = new Map<string, string>();
  const contents: Content[] = params.messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: toParts(m.content, toolNames),
  }));
  const system =
    typeof params.system === 'string'
      ? params.system
      : (params.system ?? []).map((b) => b.text).join('\n\n');
  // La vuelta final va sin declarar herramientas (Gemini 3 las llama aunque el modo sea NONE).
  const tools =
    params.tool_choice?.type === 'none'
      ? []
      : (params.tools ?? []).filter((t): t is Anthropic.Tool => 'input_schema' in t);
  // Sin herramientas, Gemini igual copia llamadas del historial: se le pide texto explícitamente.
  const lastContent = contents.at(-1);
  if (params.tool_choice?.type === 'none' && lastContent?.role === 'user') {
    lastContent.parts.push({ text: NO_TOOLS });
  }
  return {
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    contents,
    ...(tools.length > 0
      ? {
          tools: [
            {
              functionDeclarations: tools.map((t) => ({
                name: t.name,
                description: t.description ?? '',
                parametersJsonSchema: t.input_schema,
              })),
            },
          ],
          toolConfig: { functionCallingConfig: toolConfig(params.tool_choice) },
        }
      : {}),
    // Razonamiento bajo: es un chat de ventas y el objetivo es contestar en 5 s.
    generationConfig: {
      maxOutputTokens: params.max_tokens,
      thinkingConfig: { thinkingLevel: 'low' },
    },
  };
}

/** Traduce la respuesta de Gemini a un `Message` de Anthropic. */
export function fromGeminiResponse(model: string, body: GeminiResponse): Anthropic.Message {
  const candidate = body.candidates?.[0];
  const content: Anthropic.ContentBlock[] = [];
  let calls = 0;
  for (const part of candidate?.content?.parts ?? []) {
    if (part.thought === true) continue;
    const signature = part.thoughtSignature as string | undefined;
    const signed: Signed = signature ? { thought_signature: signature } : {};
    if (typeof part.text === 'string' && part.text !== '') {
      content.push({ type: 'text', text: part.text, citations: null, ...signed });
    } else if (part.functionCall) {
      const call = part.functionCall as { id?: string; name: string; args?: unknown };
      content.push({
        type: 'tool_use',
        id: call.id ?? `call_${body.responseId ?? 'gemini'}_${calls}`,
        name: call.name,
        input: call.args ?? {},
        ...signed,
      } as Anthropic.ToolUseBlock);
      calls += 1;
    }
  }
  const usage = body.usageMetadata ?? {};
  const cached = usage.cachedContentTokenCount ?? 0;
  const stopReason: Anthropic.StopReason =
    calls > 0 ? 'tool_use' : candidate?.finishReason === 'MAX_TOKENS' ? 'max_tokens' : 'end_turn';
  return {
    id: body.responseId ?? 'gemini',
    type: 'message',
    role: 'assistant',
    model: body.modelVersion ?? model,
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    // El razonamiento se cobra como salida.
    usage: {
      input_tokens: (usage.promptTokenCount ?? 0) - cached,
      output_tokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
      cache_read_input_tokens: cached,
      cache_creation_input_tokens: 0,
    } as Anthropic.Usage,
  } as Anthropic.Message;
}

/** Cliente real de Gemini: timeout corto y un reintento ante 500/503 o red, como el de Claude. */
export function createGeminiLlm(apiKey: string, options: GeminiOptions = {}): LlmClient {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  return {
    async create(params) {
      const url = `${BASE_URL}/models/${params.model}:generateContent`;
      const body = JSON.stringify(toGeminiRequest(params));
      for (let attempt = 0; ; attempt += 1) {
        const last = attempt >= 1;
        let response: Response;
        try {
          response = await doFetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
            body,
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (error) {
          if (last) throw error;
          continue;
        }
        if (response.ok) {
          return fromGeminiResponse(params.model, (await response.json()) as GeminiResponse);
        }
        if (!last && (response.status === 500 || response.status === 503)) continue;
        const text = await response.text();
        let message = text.slice(0, 300);
        try {
          message =
            (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? message;
        } catch {
          // cuerpo que no es JSON: va el texto recortado
        }
        throw new GeminiError(response.status, message);
      }
    },
  };
}
