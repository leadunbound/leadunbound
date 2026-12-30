import { z } from 'zod';
import { createAdapter, outputSchema, type AdapterOptions, type Dialect, type ProviderAdapter } from './adapter.js';

/** The Messages API requires an output limit. */
export const MAX_OUTPUT_TOKENS = 8_192;

// Array limits above one are refused by the API and complex patterns may be.
const UNSUPPORTED = ['$schema', 'maxItems', 'pattern'];

const messageSchema = z.object({
  content: z.array(z.object({ type: z.string(), text: z.unknown().optional() })),
  stop_reason: z.string().nullish(),
  usage: z.unknown().optional(),
});

const dialect: Dialect = {
  kind: 'anthropic',
  path: '/messages',
  body: (model, task, system, user) => ({
    model,
    max_tokens: MAX_OUTPUT_TOKENS,
    system,
    messages: [{ role: 'user', content: user }],
    output_config: { format: { type: 'json_schema', schema: outputSchema(task, UNSUPPORTED) } },
  }),
  read(payload) {
    const message = messageSchema.safeParse(payload);
    if (!message.success) return { code: 'invalid_response' };
    const { content, stop_reason: stopReason, usage } = message.data;
    if (stopReason === 'tool_use' || stopReason === 'pause_turn' || content.some((block) => block.type.includes('tool'))) {
      return { code: 'tool_call_rejected' };
    }
    if (stopReason === 'refusal') return { code: 'refused' };
    if (stopReason === 'schema_enforcement_failed') return { code: 'invalid_schema' };
    if (stopReason !== 'end_turn' && stopReason !== 'stop_sequence') return { code: 'invalid_response' };
    const answers = content.filter((block) => block.type !== 'thinking' && block.type !== 'redacted_thinking');
    const [answer] = answers;
    if (answers.length !== 1 || answer?.type !== 'text' || typeof answer.text !== 'string') return { code: 'invalid_response' };
    return { content: answer.text, usage: usage ?? null };
  },
};

export const createAnthropicAdapter = (options: AdapterOptions): ProviderAdapter => createAdapter(dialect, options);
