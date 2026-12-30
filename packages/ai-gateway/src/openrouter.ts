import { z } from 'zod';
import { createAdapter, statusCode, type AdapterOptions, type Dialect, type ProviderAdapter } from './adapter.js';
import { chatCompletions } from './chat-completions.js';

// OpenRouter can report a failure with HTTP 200, as a top-level `error` or a choice that ended in `error`.
const failureSchema = z.object({
  error: z.object({ code: z.unknown().optional() }).optional(),
  choices: z.array(z.object({ finish_reason: z.unknown().optional() })).optional(),
});

const dialect: Dialect = {
  ...chatCompletions,
  kind: 'openrouter',
  body: (...request) => ({
    ...chatCompletions.body(...request),
    // Owner: only upstream providers that do not collect prompts, never relaxed when a model is unavailable.
    // No automatic fallback (ADR-031 D3), and only providers that honour the schema.
    provider: { data_collection: 'deny', allow_fallbacks: false, require_parameters: true },
  }),
  read(payload) {
    const failure = failureSchema.safeParse(payload).data;
    if (failure?.error) {
      const { code } = failure.error;
      return { code: (typeof code === 'number' ? statusCode(code) : null) ?? 'server_error' };
    }
    if (failure?.choices?.some((choice) => choice.finish_reason === 'error')) return { code: 'server_error' };
    return chatCompletions.read(payload);
  },
};

export const createOpenRouterAdapter = (options: AdapterOptions): ProviderAdapter => createAdapter(dialect, options);
