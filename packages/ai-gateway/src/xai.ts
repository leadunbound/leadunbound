import { z } from 'zod';
import { createAdapter, type AdapterOptions, type Dialect, type ProviderAdapter } from './adapter.js';
import { chatCompletions } from './chat-completions.js';

// What xAI reports when it searched or ran a tool on its own side.
const serverSideUseSchema = z.object({
  usage: z.object({
    num_sources_used: z.number().optional(),
    server_side_tool_usage_details: z.record(z.string(), z.unknown()).nullish(),
  }),
});

const used = (count: unknown) => typeof count === 'number' && count > 0;

const dialect: Dialect = {
  ...chatCompletions,
  kind: 'xai',
  // xAI documents live search as on by default; models here get no network access.
  body: (...request) => ({ ...chatCompletions.body(...request), search_parameters: { mode: 'off' } }),
  read(payload) {
    const usage = serverSideUseSchema.safeParse(payload).data?.usage;
    if (used(usage?.num_sources_used) || Object.values(usage?.server_side_tool_usage_details ?? {}).some(used)) {
      return { code: 'tool_call_rejected' };
    }
    return chatCompletions.read(payload);
  },
};

export const createXaiAdapter = (options: AdapterOptions): ProviderAdapter => createAdapter(dialect, options);
