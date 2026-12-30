import { z } from 'zod';
import { outputSchema, type Dialect } from './adapter.js';

const completionSchema = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullish(),
        message: z.object({
          content: z.unknown().optional(),
          refusal: z.unknown().optional(),
          tool_calls: z.unknown().optional(),
          function_call: z.unknown().optional(),
        }),
      }),
    )
    .min(1),
  usage: z.unknown().optional(),
});
type Choice = z.infer<typeof completionSchema>['choices'][number];

const asksForTool = ({ finish_reason, message }: Choice) =>
  finish_reason === 'tool_calls' ||
  finish_reason === 'function_call' ||
  message.function_call != null ||
  (message.tool_calls != null && !(Array.isArray(message.tool_calls) && message.tool_calls.length === 0));

/** The `/chat/completions` request and response shared by OpenAI, OpenRouter and compatible servers. */
export const chatCompletions: Omit<Dialect, 'kind'> = {
  path: '/chat/completions',
  body: (model, task, system, user) => ({
    model,
    stream: false,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    response_format: { type: 'json_schema', json_schema: { name: task, strict: true, schema: outputSchema(task) } },
  }),
  read(payload) {
    const envelope = completionSchema.safeParse(payload);
    if (!envelope.success) return { code: 'invalid_response' };
    const { choices, usage } = envelope.data;
    if (choices.some(asksForTool)) return { code: 'tool_call_rejected' };
    const [choice] = choices;
    if (choice?.message.refusal || choice?.finish_reason === 'content_filter') return { code: 'refused' };
    const content = choice?.message.content;
    // Only one answer is asked for, and one cut off at the token limit is not an answer.
    if (choices.length !== 1 || choice?.finish_reason === 'length' || typeof content !== 'string') return { code: 'invalid_response' };
    return { content, usage: usage ?? null };
  },
};
