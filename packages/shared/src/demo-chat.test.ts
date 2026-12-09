import { describe, expect, it } from 'vitest';
import { demoChatRequestSchema } from './demo-chat.js';

const id = '3f2b1c9e-1d2a-4c3b-9a8e-0f1e2d3c4b5a';

describe('demoChatRequestSchema', () => {
  it('acepta los botones del bot: confirmar, cancelar, mantener y cambiar de día', () => {
    for (const choice of [
      `confirmar:${id}`,
      `cancelar:${id}`,
      `mantener:${id}`,
      `dia:${id}:2026-12-12`,
    ]) {
      expect(demoChatRequestSchema.safeParse({ sessionId: id, choice }).success, choice).toBe(true);
    }
    expect(demoChatRequestSchema.safeParse({ sessionId: id, choice: `dia:${id}` }).success).toBe(
      false,
    );
  });

  it('la traza es opcional y booleana', () => {
    expect(
      demoChatRequestSchema.safeParse({ sessionId: id, text: 'hola', trace: true }).success,
    ).toBe(true);
    expect(
      demoChatRequestSchema.safeParse({ sessionId: id, text: 'hola', trace: 'sí' }).success,
    ).toBe(false);
  });
});
