import { DEMO_CHAT_PATH, demoChatResponseSchema, type DemoChatRequest } from '@fasttrack/shared';
import { useMutation } from '@tanstack/react-query';
import { apiRequest } from './client.js';

export function useDemoChat() {
  return useMutation({
    mutationFn: (body: DemoChatRequest) =>
      apiRequest(DEMO_CHAT_PATH.replace(/^\/v1/, ''), {
        method: 'POST',
        body,
        schema: demoChatResponseSchema,
      }),
  });
}
