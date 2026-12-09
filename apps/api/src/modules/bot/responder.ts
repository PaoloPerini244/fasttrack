import Anthropic from '@anthropic-ai/sdk';
import type { Db } from '../../db/index.js';
import type { Responder } from '../whatsapp/worker.js';
import { routeByContact } from '../supplier-receipts/whatsapp.js';
import { respond, type LlmClient } from './bot.js';
import { createGeminiLlm } from './gemini-llm.js';

/** Cliente real de Claude: timeout corto y un reintento (el objetivo es contestar en 5 s). */
export function createLlmClient(apiKey: string): LlmClient {
  const client = new Anthropic({ apiKey, timeout: 15_000, maxRetries: 1 });
  return { create: (params) => client.messages.create(params) };
}

export interface LlmKeys {
  ANTHROPIC_API_KEY?: string | undefined;
  GEMINI_API_KEY?: string | undefined;
}

/** El proveedor sale del modelo: `gemini-*` va a Google con su clave; el resto, a Claude. */
export function llmForModel(model: string, keys: LlmKeys): LlmClient | undefined {
  if (model.startsWith('gemini-')) {
    return keys.GEMINI_API_KEY ? createGeminiLlm(keys.GEMINI_API_KEY) : undefined;
  }
  return keys.ANTHROPIC_API_KEY ? createLlmClient(keys.ANTHROPIC_API_KEY) : undefined;
}

/** El bot como `Responder` del canal de WhatsApp; los proveedores reconocidos van a recepción. */
export function createBotResponder(db: Db, model: string, llm: LlmClient): Responder {
  return routeByContact({ db, llm, model }, async (inbound) => {
    const result = await respond({ db, llm, model }, inbound);
    return { reply: result.reply, trace: result.trace };
  });
}
