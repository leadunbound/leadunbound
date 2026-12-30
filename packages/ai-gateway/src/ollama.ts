import { z } from 'zod';
import { createAdapter, outputSchema, type AdapterOptions, type Dialect, type ProviderAdapter } from './adapter.js';

// Ollama turns the schema into a grammar; large repetition limits can make that fail.
const UNSUPPORTED = ['$schema', 'minLength', 'maxLength', 'maxItems', 'pattern'];

const chatSchema = z.object({
  message: z.object({ content: z.string(), tool_calls: z.unknown().optional() }),
  done: z.literal(true),
  done_reason: z.string().optional(),
  prompt_eval_count: z.unknown().optional(),
  eval_count: z.unknown().optional(),
});

const dialect: Dialect = {
  kind: 'ollama',
  // The native API: an Ollama endpoint URL has no /v1.
  path: '/api/chat',
  body: (model, task, system, user) => ({
    model,
    stream: false,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    format: outputSchema(task, UNSUPPORTED),
  }),
  read(payload) {
    const chat = chatSchema.safeParse(payload);
    if (!chat.success) return { code: 'invalid_response' };
    const { message, done_reason: doneReason, prompt_eval_count, eval_count } = chat.data;
    const { tool_calls: toolCalls } = message;
    if (toolCalls != null && !(Array.isArray(toolCalls) && toolCalls.length === 0)) return { code: 'tool_call_rejected' };
    if (doneReason === 'length') return { code: 'invalid_response' };
    return { content: message.content, usage: { prompt_eval_count, eval_count } };
  },
};

export const createOllamaAdapter = (options: AdapterOptions): ProviderAdapter => createAdapter(dialect, options);
