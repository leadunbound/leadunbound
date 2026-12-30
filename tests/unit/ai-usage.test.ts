import { describe, expect, it } from 'vitest';
import { redactSecrets } from '../../packages/shared/src/redaction.js';
import { measureUsage } from '../../apps/worker/src/usage.js';

const reported = { label: 'reported', inputTokens: 10, outputTokens: 4 };

describe('interpreting provider usage blocks', () => {
  it('reads each provider shape', () => {
    for (const kind of ['openai', 'openrouter', 'xai', 'openai_compatible'] as const) {
      expect(measureUsage(kind, { prompt_tokens: 10, completion_tokens: 4 }, {}, {}), kind).toEqual(reported);
    }
    expect(measureUsage('ollama', { prompt_eval_count: 10, eval_count: 4 }, {}, {})).toEqual(reported);
    expect(measureUsage('anthropic', { input_tokens: 2, cache_creation_input_tokens: 3, cache_read_input_tokens: 5, output_tokens: 4 }, {}, {})).toEqual(reported);
  });

  it('estimates from bytes when either figure is missing or impossible', () => {
    const estimated = { label: 'estimated', inputTokens: Buffer.byteLength('{"a":"é"}'), outputTokens: 0 };
    for (const usage of [undefined, null, 'x', {}, { prompt_tokens: 1 }, { prompt_tokens: -1, completion_tokens: 1 }, { prompt_tokens: 1.5, completion_tokens: 1 }, { prompt_tokens: 1e12, completion_tokens: 1 }]) {
      expect(measureUsage('openai', usage, { a: 'é' }, null), JSON.stringify(usage)).toEqual(estimated);
    }
  });
});

describe('redaction', () => {
  it('replaces recognised key formats at any depth and keeps other text', () => {
    const keys = [`sk-ant-${'a'.repeat(30)}`, `xai-${'b'.repeat(30)}`, `ghp_${'c'.repeat(36)}`, `AKIA${'Z'.repeat(16)}`, `Bearer ${'d'.repeat(30)}`,
      '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----'];
    for (const key of keys) expect(redactSecrets({ list: [`before ${key} after`] }), key).toEqual({ list: ['before [redacted] after'] });
    const plain = { text: 'task-force risk-based sk-short', n: 1, flag: true, none: null };
    expect(redactSecrets(plain)).toEqual(plain);
  });
});
