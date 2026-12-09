import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import { createGeminiLlm, fromGeminiResponse, GeminiError, toGeminiRequest } from './gemini-llm.js';
import { llmForModel } from './responder.js';

const tool: Anthropic.Tool = {
  name: 'find_products',
  description: 'Busca productos',
  input_schema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
};

describe('toGeminiRequest', () => {
  it('traduce sistema, herramientas, imágenes y la vuelta de una herramienta con su firma', () => {
    const body = toGeminiRequest({
      model: 'gemini-3.5-flash',
      max_tokens: 400,
      system: [{ type: 'text', text: 'Sos un vendedor.' }],
      tools: [tool],
      tool_choice: { type: 'auto' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } },
            { type: 'text', text: 'quiero coca' },
          ],
        },
        {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'c1',
              name: 'find_products',
              input: { q: 'coca' },
              thought_signature: 'SIG',
            } as Anthropic.ToolUseBlockParam,
          ],
        },
        {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'c1', content: '[{"id":1}]' }],
        },
      ],
    });
    expect(body.systemInstruction).toEqual({ parts: [{ text: 'Sos un vendedor.' }] });
    expect(body.tools?.[0]?.functionDeclarations[0]).toMatchObject({
      name: 'find_products',
      parametersJsonSchema: tool.input_schema,
    });
    expect(body.toolConfig).toEqual({ functionCallingConfig: { mode: 'AUTO' } });
    expect(body.generationConfig.maxOutputTokens).toBe(400);
    expect(body.contents).toEqual([
      {
        role: 'user',
        parts: [{ inlineData: { mimeType: 'image/png', data: 'AAA' } }, { text: 'quiero coca' }],
      },
      {
        role: 'model',
        parts: [
          {
            functionCall: { id: 'c1', name: 'find_products', args: { q: 'coca' } },
            thoughtSignature: 'SIG',
          },
        ],
      },
      {
        role: 'user',
        parts: [
          {
            functionResponse: {
              id: 'c1',
              name: 'find_products',
              response: { result: '[{"id":1}]' },
            },
          },
        ],
      },
    ]);
  });

  it('fuerza una herramienta o las apaga', () => {
    const base = { model: 'gemini-3.5-flash', max_tokens: 10, tools: [tool], messages: [] };
    expect(
      toGeminiRequest({ ...base, tool_choice: { type: 'tool', name: 'find_products' } }).toolConfig,
    ).toEqual({ functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['find_products'] } });
    const none = toGeminiRequest({
      ...base,
      tool_choice: { type: 'none' },
      messages: [{ role: 'user', content: 'hola' }],
    });
    expect(none.tools).toBeUndefined();
    expect(none.toolConfig).toBeUndefined();
    // Sin herramientas, igual se le pide texto: Gemini 3 copia llamadas del historial.
    expect(none.contents[0]?.parts.at(-1)?.text).toMatch(/solo con texto/);
  });
});

describe('fromGeminiResponse', () => {
  it('devuelve tool_use con la firma, sin el razonamiento, y separa la caché del uso', () => {
    const message = fromGeminiResponse('gemini-3.5-flash', {
      candidates: [
        {
          finishReason: 'STOP',
          content: {
            parts: [
              { text: 'pensando…', thought: true },
              {
                functionCall: { id: 'c9', name: 'find_products', args: { q: 'coca' } },
                thoughtSignature: 'S',
              },
            ],
          },
        },
      ],
      usageMetadata: {
        promptTokenCount: 100,
        cachedContentTokenCount: 40,
        candidatesTokenCount: 10,
        thoughtsTokenCount: 5,
      },
    });
    expect(message.stop_reason).toBe('tool_use');
    expect(message.content).toEqual([
      {
        type: 'tool_use',
        id: 'c9',
        name: 'find_products',
        input: { q: 'coca' },
        thought_signature: 'S',
      },
    ]);
    expect(message.usage).toMatchObject({
      input_tokens: 60,
      cache_read_input_tokens: 40,
      output_tokens: 15,
    });
  });

  it('texto común termina el turno; MAX_TOKENS se avisa', () => {
    const text = fromGeminiResponse('m', {
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Hola' }] } }],
    });
    expect(text.stop_reason).toBe('end_turn');
    expect(text.content).toMatchObject([{ type: 'text', text: 'Hola' }]);
    const cut = fromGeminiResponse('m', {
      candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: 'Ho' }] } }],
    });
    expect(cut.stop_reason).toBe('max_tokens');
  });
});

describe('createGeminiLlm', () => {
  const params = {
    model: 'gemini-3.5-flash',
    max_tokens: 10,
    messages: [{ role: 'user' as const, content: 'hola' }],
  };
  const ok = () =>
    new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Hola' }] } }] }));

  it('manda la clave en la cabecera y reintenta una vez ante 503', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('ocupado', { status: 503 }))
      .mockResolvedValueOnce(ok());
    const message = await createGeminiLlm('k', { fetch }).create(params);
    expect(message.content).toMatchObject([{ text: 'Hola' }]);
    expect(fetch).toHaveBeenCalledTimes(2);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toContain('/models/gemini-3.5-flash:generateContent');
    expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe('k');
  });

  it('un 429 (cuota) falla enseguida con el mensaje de Google', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ error: { message: 'Quota exceeded' } }), { status: 429 }),
      );
    await expect(createGeminiLlm('k', { fetch }).create(params)).rejects.toThrow(
      new GeminiError(429, 'Quota exceeded'),
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('llmForModel', () => {
  it('elige el proveedor por el modelo y pide su clave', () => {
    expect(llmForModel('gemini-3.5-flash', { GEMINI_API_KEY: 'g' })).toBeDefined();
    expect(llmForModel('gemini-3.5-flash', { ANTHROPIC_API_KEY: 'a' })).toBeUndefined();
    expect(llmForModel('claude-haiku-4-5', { ANTHROPIC_API_KEY: 'a' })).toBeDefined();
    expect(llmForModel('claude-haiku-4-5', { GEMINI_API_KEY: 'g' })).toBeUndefined();
  });
});
