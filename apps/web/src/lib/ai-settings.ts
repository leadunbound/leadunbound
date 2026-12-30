/** Logic of /settings/ai, kept apart from the screens so it can be tested. The server enforces every rule. */
export interface Destination {
  location: 'local' | 'remote';
  acknowledged: boolean;
}

export interface Provider {
  id: string;
  kind: string;
  displayName: string;
  endpointName: string | null;
  enabled: boolean;
  version: number;
  destination: Destination | null;
  key: { lastFour: string | null; createdAt: string } | null;
  blockedBy: 'not_configured' | 'real_credentials_prohibited' | null;
  status: 'not_configured' | 'untested' | 'connected' | 'failed';
  failure: string | null;
  lastTestAt: string | null;
  lastTestId: string | null;
  validatedLiveAt: string | null;
}

export interface Endpoint {
  name: string;
  kind: string;
  location: 'local' | 'remote';
}

export interface Route {
  task: string;
  providerId: string;
  model: string;
}

export const KIND_LABELS: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  openrouter: 'OpenRouter',
  xai: 'xAI',
  ollama: 'Ollama',
  openai_compatible: 'OpenAI-compatible',
  runner: 'Local CLI runner',
};

/** These kinds use an endpoint the operator approved; the others have a fixed vendor address. */
export const ENDPOINT_KINDS: ReadonlySet<string> = new Set(['ollama', 'openai_compatible']);

export const TASK_LABELS: Record<string, string> = {
  analyzeBusiness: 'Analyze business',
  suggestICP: 'Suggest ideal customer profile',
  classifySignal: 'Classify signal',
  qualifyLead: 'Qualify lead',
  generateMessage: 'Generate message',
  classifyReply: 'Classify reply',
  draftReply: 'Draft reply',
  syntheticTest: 'Connection test',
};

const PROHIBITED = 'Real provider keys are not permitted yet';

const REASONS: Record<string, string> = {
  auth_failed: 'authentication',
  unreachable: 'unreachable',
  timeout: 'timeout',
  invalid_response: 'invalid response',
  invalid_schema: 'invalid response',
  unknown_evidence: 'invalid response',
  refused: 'invalid response',
  tool_call_rejected: 'invalid response',
  blocked_destination: 'blocked destination',
  limit_reached: 'limit reached',
  rate_limited: 'limit reached',
  cancelled: 'cancelled',
  cloud_not_disabled: 'blocked destination: the Ollama server does not report its cloud features off',
  real_credentials_prohibited: `blocked destination: ${PROHIBITED.toLowerCase()}`,
};

export const failureReason = (code: string): string => REASONS[code] ?? code.replaceAll('_', ' ');

export function statusOf(provider: Provider) {
  if (provider.status === 'connected') return { tone: 'success', label: 'Connected' } as const;
  if (provider.status === 'failed') return { tone: 'danger', label: `Failed: ${failureReason(provider.failure ?? 'unknown')}` } as const;
  if (provider.status === 'untested') return { tone: 'neutral', label: 'Untested' } as const;
  return { tone: 'warning', label: 'Not configured' } as const;
}

export function enableBlocker(provider: Provider): string | null {
  if (provider.blockedBy === 'real_credentials_prohibited') return `${PROHIBITED}, so this provider cannot be enabled.`;
  if (!provider.destination) return 'Choose an approved endpoint first.';
  if (!provider.destination.acknowledged) return 'Acknowledge where it sends data first.';
  return null;
}

export function testBlocker(provider: Provider): string | null {
  return enableBlocker(provider) ?? (provider.enabled ? null : 'Enable the provider first.');
}

export function destinationText(destination: Destination | null, localOnly: boolean): string {
  if (!destination) return 'No destination';
  if (destination.location === 'local') return 'Local: on this machine or your network';
  return `Remote: outside your network${localOnly ? ' (refused while local only is on)' : ''}`;
}

/** A task runs only on its own route; nothing else is chosen for it. */
export function routeProblem(route: Route | undefined, providers: readonly Provider[], localOnly: boolean): string | null {
  if (!route) return 'No route: this task cannot run';
  const provider = providers.find(({ id }) => id === route.providerId);
  if (!provider) return 'Blocked: the provider no longer exists';
  if (!provider.enabled) return 'Blocked: the provider is disabled';
  if (localOnly && provider.destination?.location === 'remote') return 'Blocked: local only refuses this provider';
  return null;
}

export type NumberSetting =
  'dailyRequests' | 'dailyTokens' | 'concurrency' | 'inputRetentionDays' | 'outputRetentionDays' | 'metadataRetentionDays' | 'usageRetentionDays';
export type Settings = Record<NumberSetting, number> & { localOnly: boolean; noHistory: boolean };

/** The ranges mirror the API, which enforces them. */
export const NUMBER_SETTINGS: ReadonlyArray<{ name: NumberSetting; label: string; min: number; max: number }> = [
  { name: 'dailyRequests', label: 'Tasks per day', min: 0, max: 2_147_483_647 },
  { name: 'dailyTokens', label: 'Tokens per day', min: 0, max: 2_147_483_647 },
  { name: 'concurrency', label: 'Tasks running at once', min: 1, max: 100 },
  { name: 'inputRetentionDays', label: 'Days to keep inputs', min: 1, max: 30 },
  { name: 'outputRetentionDays', label: 'Days to keep outputs', min: 1, max: 30 },
  { name: 'metadataRetentionDays', label: 'Days to keep task records', min: 7, max: 90 },
  { name: 'usageRetentionDays', label: 'Days to keep usage totals', min: 30, max: 365 },
];

export const settingsFromForm = (form: Record<string, string>): Omit<Settings, 'localOnly'> => ({
  ...(Object.fromEntries(NUMBER_SETTINGS.map(({ name }) => [name, Number(form[name])])) as Record<NumberSetting, number>),
  noHistory: form.noHistory === 'on',
});

/** Retention periods a change would shorten: data already older than the new period is deleted. */
export const shortened = (current: Settings, next: Omit<Settings, 'localOnly'>): string[] =>
  NUMBER_SETTINGS.filter(({ name }) => name.endsWith('RetentionDays') && next[name] < current[name]).map(({ label }) => label);

/** The route name of the workspace default provider and model. */
export const DEFAULT_ROUTE = 'default';

/** What a task, or the default itself, will do. A blocked override does not fall back to the default. */
export function routeNote(task: string, routes: readonly Route[], providers: readonly Provider[], localOnly: boolean): string | null {
  const own = routes.find((route) => route.task === task);
  if (own) return routeProblem(own, providers, localOnly);
  if (task === DEFAULT_ROUTE) return 'No default: a task without its own route cannot run';
  const shared = routes.find((route) => route.task === DEFAULT_ROUTE);
  if (!shared) return routeProblem(undefined, providers, localOnly);
  const problem = routeProblem(shared, providers, localOnly);
  const name = providers.find(({ id }) => id === shared.providerId)?.displayName;
  return problem ? `Uses the workspace default. ${problem}` : `Uses the workspace default: ${name}, ${shared.model}`;
}

/** `crypto.randomUUID` exists only on secure origins; a self-hosted install may be plain HTTP. */
export function newIdempotencyKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
