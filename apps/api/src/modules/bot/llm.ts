// Formato propio de mensajes y herramientas entre el bot y la IA. El adaptador de cada proveedor
// (hoy solo Gemini, `gemini-llm.ts`) lo traduce al suyo; el bot y los tests no conocen ningún SDK.

/** Firma opaca del proveedor que hay que reenviar en la vuelta siguiente (Gemini 3). */
interface Signed {
  thought_signature?: string;
}

export interface LlmTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export type LlmToolChoice = { type: 'auto' | 'any' | 'none' } | { type: 'tool'; name: string };

export interface LlmTextBlock extends Signed {
  type: 'text';
  text: string;
}

export interface LlmToolUseBlock extends Signed {
  type: 'tool_use';
  id: string;
  name: string;
  input: unknown;
}

export interface LlmToolResultBlock {
  type: 'tool_result';
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}

export type LlmBlock = LlmTextBlock | LlmToolUseBlock | LlmToolResultBlock;

export interface LlmMessage {
  role: 'user' | 'assistant';
  content: string | LlmBlock[];
}

export interface LlmRequest {
  model: string;
  max_tokens: number;
  system?: string;
  messages: LlmMessage[];
  tools?: LlmTool[];
  tool_choice?: LlmToolChoice;
}

export interface LlmUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
}

export type LlmStopReason = 'end_turn' | 'tool_use' | 'max_tokens';

export interface LlmResponse {
  model: string;
  content: (LlmTextBlock | LlmToolUseBlock)[];
  stop_reason: LlmStopReason;
  usage: LlmUsage;
}

/** Lo único que el bot le pide a la IA: se inyecta para los tests y el set de prueba. */
export interface LlmClient {
  create(params: LlmRequest): Promise<LlmResponse>;
}
