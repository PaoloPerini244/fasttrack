import type {
  LlmClient,
  LlmMessage,
  LlmRequest,
  LlmResponse,
  LlmStopReason,
  LlmTextBlock,
  LlmToolChoice,
  LlmToolUseBlock,
} from './llm.js';

// Gemini detrás de `LlmClient`: traduce el formato propio de mensajes (`llm.ts`) al de
// `generateContent` (REST, sin SDK) y la respuesta de vuelta (🔌 Servicios externos › Google Gemini).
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

const signedPart = (block: { thought_signature?: string }) =>
  block.thought_signature ? { thoughtSignature: block.thought_signature } : {};

function toParts(content: LlmMessage['content'], toolNames: Map<string, string>): Part[] {
  if (typeof content === 'string') return [{ text: content }];
  return content.flatMap((block): Part[] => {
    switch (block.type) {
      case 'text':
        return [{ text: block.text, ...signedPart(block) }];
      case 'tool_use':
        toolNames.set(block.id, block.name);
        return [
          {
            functionCall: { id: block.id, name: block.name, args: block.input },
            ...signedPart(block),
          },
        ];
      case 'tool_result': {
        const result = block.content;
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
    }
  });
}

function toolConfig(choice: LlmToolChoice | undefined) {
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

/** Arma el cuerpo de `generateContent` desde el pedido propio. */
export function toGeminiRequest(params: LlmRequest) {
  const toolNames = new Map<string, string>();
  const contents: Content[] = params.messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: toParts(m.content, toolNames),
  }));
  const system = params.system;
  // La vuelta final va sin declarar herramientas (Gemini 3 las llama aunque el modo sea NONE).
  const tools = params.tool_choice?.type === 'none' ? [] : (params.tools ?? []);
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
                description: t.description,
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

/** Traduce la respuesta de Gemini al formato propio. */
export function fromGeminiResponse(model: string, body: GeminiResponse): LlmResponse {
  const candidate = body.candidates?.[0];
  const content: (LlmTextBlock | LlmToolUseBlock)[] = [];
  let calls = 0;
  for (const part of candidate?.content?.parts ?? []) {
    if (part.thought === true) continue;
    const signature = part.thoughtSignature as string | undefined;
    const signed = signature ? { thought_signature: signature } : {};
    if (typeof part.text === 'string' && part.text !== '') {
      content.push({ type: 'text', text: part.text, ...signed });
    } else if (part.functionCall) {
      const call = part.functionCall as { id?: string; name: string; args?: unknown };
      content.push({
        type: 'tool_use',
        id: call.id ?? `call_${body.responseId ?? 'gemini'}_${calls}`,
        name: call.name,
        input: call.args ?? {},
        ...signed,
      });
      calls += 1;
    }
  }
  const usage = body.usageMetadata ?? {};
  const cached = usage.cachedContentTokenCount ?? 0;
  const stopReason: LlmStopReason =
    calls > 0 ? 'tool_use' : candidate?.finishReason === 'MAX_TOKENS' ? 'max_tokens' : 'end_turn';
  return {
    model: body.modelVersion ?? model,
    content,
    stop_reason: stopReason,
    // El razonamiento se cobra como salida.
    usage: {
      input_tokens: (usage.promptTokenCount ?? 0) - cached,
      output_tokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
      cache_read_input_tokens: cached,
    },
  };
}

/** Cliente real de Gemini: timeout corto y un reintento ante 500/503 o red. */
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
