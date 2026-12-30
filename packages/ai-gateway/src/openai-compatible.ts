import { createAdapter, type AdapterOptions, type ProviderAdapter } from './adapter.js';
import { chatCompletions } from './chat-completions.js';

export const createOpenAiCompatibleAdapter = (options: AdapterOptions): ProviderAdapter =>
  createAdapter({ ...chatCompletions, kind: 'openai_compatible' }, options);
