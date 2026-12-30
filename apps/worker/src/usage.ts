import type { ProviderKind } from '@osp/ai-gateway';

export interface Usage {
  label: 'reported' | 'estimated';
  inputTokens: number;
  outputTokens: number;
}

const MAX_TOKENS = 100_000_000;
const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_TOKENS ? value : null;

function reported(kind: ProviderKind, usage: unknown): Usage | null {
  if (typeof usage !== 'object' || usage === null) return null;
  const block = usage as Record<string, unknown>;
  const [input, output] =
    kind === 'anthropic' ? [block.input_tokens, block.output_tokens]
    : kind === 'ollama' ? [block.prompt_eval_count, block.eval_count]
    : [block.prompt_tokens, block.completion_tokens];
  let inputTokens = count(input);
  const outputTokens = count(output);
  if (inputTokens === null || outputTokens === null) return null;
  // Anthropic reports cached input apart from input_tokens.
  if (kind === 'anthropic') inputTokens += (count(block.cache_creation_input_tokens) ?? 0) + (count(block.cache_read_input_tokens) ?? 0);
  return { label: 'reported', inputTokens, outputTokens };
}

const bytes = (value: unknown) => (value === undefined || value === null ? 0 : Buffer.byteLength(JSON.stringify(value)));

/**
 * The provider's figures when both are sound. Otherwise one token per byte of the task's input and
 * output: deliberately high, so a provider that reports nothing cannot pass the daily token limit.
 */
export function measureUsage(kind: ProviderKind, usage: unknown, input: unknown, output: unknown): Usage {
  return reported(kind, usage) ?? { label: 'estimated', inputTokens: bytes(input), outputTokens: bytes(output) };
}
