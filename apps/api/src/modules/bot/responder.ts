import Anthropic from '@anthropic-ai/sdk';
import type { Db } from '../../db/index.js';
import type { Responder } from '../whatsapp/worker.js';
import { respond, type LlmClient } from './bot.js';

/** Cliente real de Claude: timeout corto y un reintento (el objetivo es contestar en 5 s). */
export function createLlmClient(apiKey: string): LlmClient {
  const client = new Anthropic({ apiKey, timeout: 15_000, maxRetries: 1 });
  return { create: (params) => client.messages.create(params) };
}

/** El bot como `Responder` del canal de WhatsApp. */
export function createBotResponder(
  db: Db,
  apiKey: string,
  model: string,
  llm = createLlmClient(apiKey),
): Responder {
  return async (inbound) => {
    const result = await respond({ db, llm, model }, inbound);
    return { reply: result.reply, trace: result.trace };
  };
}
