import { describe, expect, it } from 'vitest';
import { AI_TASKS } from '../../packages/shared/src/ai-tasks.js';
import { NUMBER_SETTINGS, TASK_LABELS, settingsFromForm, shortened, destinationText, enableBlocker, failureReason, newIdempotencyKey, routeNote, routeProblem, statusOf, testBlocker, type Provider } from '../../apps/web/src/lib/ai-settings.js';

const provider: Provider = {
  id: 'p', kind: 'openai_compatible', displayName: 'Local', endpointName: 'lm', enabled: true, version: 0,
  destination: { location: 'local', acknowledged: true }, key: null, blockedBy: null,
  status: 'untested', failure: null, lastTestAt: null, lastTestId: null, validatedLiveAt: null,
};

describe('provider states', () => {
  it('names each state of the plan', () => {
    for (const [status, label] of [['not_configured', 'Not configured'], ['untested', 'Untested'], ['connected', 'Connected'], ['failed', 'Failed']] as const) {
      expect(statusOf({ ...provider, status, failure: status === 'failed' ? 'timeout' : null }).label).toContain(label);
    }
  });

  it('puts every failure code into the plan\'s words, and keeps an unknown code readable', () => {
    for (const [code, words] of [
      ['auth_failed', 'authentication'], ['unreachable', 'unreachable'], ['timeout', 'timeout'], ['invalid_response', 'invalid response'],
      ['invalid_schema', 'invalid response'], ['blocked_destination', 'blocked destination'], ['limit_reached', 'limit reached'],
      ['rate_limited', 'limit reached'], ['cancelled', 'cancelled'],
    ]) {
      expect(failureReason(code!), code).toBe(words);
    }
    expect(failureReason('lease_expired')).toBe('lease expired');
    expect(failureReason('cloud_not_disabled')).toContain('cloud features');
    expect(failureReason('real_credentials_prohibited')).toContain('not permitted');
  });
});

describe('what stops enabling and testing', () => {
  it('asks for the destination to be acknowledged before the first test', () => {
    const unacknowledged = { ...provider, destination: { location: 'local' as const, acknowledged: false } };
    expect(enableBlocker(unacknowledged)).toContain('Acknowledge');
    expect(testBlocker(unacknowledged)).toContain('Acknowledge');
  });

  it('explains a missing destination, a prohibited key and a disabled provider', () => {
    expect(enableBlocker({ ...provider, destination: null, blockedBy: 'not_configured' })).toContain('endpoint');
    expect(enableBlocker({ ...provider, blockedBy: 'real_credentials_prohibited' })).toContain('not permitted');
    expect(testBlocker({ ...provider, enabled: false })).toContain('Enable');
    expect(enableBlocker(provider)).toBeNull();
    expect(testBlocker(provider)).toBeNull();
  });

  it('says where data goes and when local only refuses it', () => {
    expect(destinationText({ location: 'local', acknowledged: false }, true)).toBe('Local: on this machine or your network');
    expect(destinationText({ location: 'remote', acknowledged: false }, false)).toBe('Remote: outside your network');
    expect(destinationText({ location: 'remote', acknowledged: false }, true)).toContain('refused while local only is on');
    expect(destinationText(null, true)).toBe('No destination');
  });
});

describe('routing', () => {
  it('lists every task the platform knows', () => {
    expect(Object.keys(TASK_LABELS).sort()).toEqual([...AI_TASKS].sort());
  });

  it('shows why a task cannot run instead of choosing another provider', () => {
    const route = { task: 'qualifyLead', providerId: 'p', model: 'm' };
    expect(routeProblem(undefined, [provider], true)).toBe('No route: this task cannot run');
    expect(routeProblem(route, [], true)).toContain('no longer exists');
    expect(routeProblem(route, [{ ...provider, enabled: false }], true)).toContain('disabled');
    expect(routeProblem(route, [{ ...provider, destination: { location: 'remote', acknowledged: true } }], true)).toContain('local only');
    expect(routeProblem(route, [provider], true)).toBeNull();
  });
});

describe('the workspace default', () => {
  const route = (task: string, providerId = 'p', model = 'm') => ({ task, providerId, model });
  const note = (task: string, routes: ReturnType<typeof route>[], providers = [provider]) => routeNote(task, routes, providers, true);

  it('is what a task without its own route uses', () => {
    expect(note('qualifyLead', [route('default', 'p', 'shared')])).toBe('Uses the workspace default: Local, shared');
    expect(note('qualifyLead', [route('default'), route('qualifyLead')])).toBeNull();
    expect(note('qualifyLead', [])).toBe('No route: this task cannot run');
    expect(note('default', [])).toBe('No default: a task without its own route cannot run');
  });

  it('is never used in place of a blocked override', () => {
    const off = { ...provider, id: 'off', enabled: false };
    expect(note('qualifyLead', [route('default'), route('qualifyLead', 'off')], [provider, off])).toBe('Blocked: the provider is disabled');
    expect(note('qualifyLead', [route('default', 'off')], [off])).toBe('Uses the workspace default. Blocked: the provider is disabled');
  });
});

describe('limits and retention', () => {
  it('offers each approved setting with its range and reads the form as numbers', () => {
    expect(NUMBER_SETTINGS.map(({ name, min, max }) => [name, min, max])).toEqual([
      ['dailyRequests', 0, 2147483647], ['dailyTokens', 0, 2147483647], ['concurrency', 1, 100],
      ['inputRetentionDays', 1, 30], ['outputRetentionDays', 1, 30], ['metadataRetentionDays', 7, 90], ['usageRetentionDays', 30, 365],
    ]);
    const form = Object.fromEntries(NUMBER_SETTINGS.map(({ name, min }) => [name, String(min)]));
    expect(settingsFromForm(form)).toMatchObject({ concurrency: 1, metadataRetentionDays: 7, noHistory: false });
    expect(settingsFromForm({ ...form, noHistory: 'on' }).noHistory).toBe(true);
    expect(settingsFromForm(form)).not.toHaveProperty('localOnly');
  });

  it('names the retention periods a change would shorten, which deletes data', () => {
    const current = { ...settingsFromForm(Object.fromEntries(NUMBER_SETTINGS.map(({ name, max }) => [name, String(max)]))), localOnly: true };
    expect(shortened(current, current)).toEqual([]);
    expect(shortened(current, { ...current, dailyRequests: 1, concurrency: 1 })).toEqual([]);
    expect(shortened(current, { ...current, inputRetentionDays: 1, usageRetentionDays: 30 })).toEqual(['Days to keep inputs', 'Days to keep usage totals']);
  });
});

describe('idempotency keys', () => {
  it('are version 4 UUIDs, also where randomUUID is unavailable', () => {
    const keys = new Set(Array.from({ length: 50 }, newIdempotencyKey));
    expect(keys.size).toBe(50);
    for (const key of keys) expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
