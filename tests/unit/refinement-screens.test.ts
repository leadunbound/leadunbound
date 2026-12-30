import { describe, expect, it } from 'vitest';
import { REAL_CREDENTIALS_PERMITTED, RSS_LIVE_ENABLED } from '../../packages/shared/src/index.js';
import { sizeRange } from '../../packages/shared/src/icp-match.js';
import { PROVIDER_CHOICES, SOURCE_CHOICES } from '../../apps/web/src/lib/choices.js';
import { draftKey, endDrafts, purgeDrafts, type Store } from '../../apps/web/src/lib/drafts.js';
import { activationChecklist, fetchableSources, type CampaignFacts } from '../../apps/web/src/lib/checklist.js';
import { COUNTRY_CODES, SIZE_PRESETS, addTags, countryName, countryOf, searchCountries } from '../../apps/web/src/lib/pickers.js';
import { delaysFrom, waitHint, waitsFrom } from '../../apps/web/src/lib/sequence.js';
import { SOURCE_KINDS } from '../../apps/web/src/lib/settings.js';

describe('choosing countries', () => {
  it('offers every ISO 3166-1 code once, with a readable name', () => {
    expect(COUNTRY_CODES).toHaveLength(249);
    expect(new Set(COUNTRY_CODES).size).toBe(249);
    expect(COUNTRY_CODES.every((code) => /^[A-Z]{2}$/.test(code) && countryName(code) !== code)).toBe(true);
    expect(countryName('DE')).toBe('Germany');
  });

  it('keeps a stored code the list does not know', () => {
    expect(countryName('XX')).toBe('XX');
    expect(countryOf('xx')).toBe('XX');
  });

  it('does not show a stored code outside ISO 3166-1 as the country it resembles', () => {
    // `UK` is not `GB`: an ICP holding it does not match a British company, so it must not look as if it does.
    expect(countryName('GB')).toBe('United Kingdom');
    expect(countryName('UK')).toBe('UK');
  });

  it('maps a typed name or code to the canonical code, and nothing else', () => {
    expect(countryOf('germany')).toBe('DE');
    expect(countryOf(' de ')).toBe('DE');
    expect(countryOf('germanyy')).toBeNull();
    expect(countryOf('')).toBeNull();
  });

  it('searches by name or code, best match first, leaving out what is chosen', () => {
    expect(searchCountries('de', [])[0]).toBe('DE');
    expect(searchCountries('austr', [])).toEqual(['AU', 'AT']);
    expect(searchCountries('austr', ['AU'])).toEqual(['AT']);
    expect(searchCountries('', [])).toEqual([]);
  });
});

describe('tags', () => {
  it('keeps free wording, including commas, and ignores repeats in any case', () => {
    expect(addTags(['CTO'], 'Sales, marketing\ncto\n  Head of IT ')).toEqual(['CTO', 'Sales, marketing', 'Head of IT']);
  });

  it('stops at the 50 values the server accepts', () => {
    const full = Array.from({ length: 50 }, (_, index) => `v${index}`);
    expect(addTags(full, 'one more')).toEqual(full);
  });

  it('offers only company sizes the matcher reads as ranges', () => {
    for (const preset of SIZE_PRESETS) expect(sizeRange(preset), preset).not.toBeNull();
  });
});

describe('email sequence steps', () => {
  it('turns follow-up waits into the stored delays, first message at zero', () => {
    expect(delaysFrom([])).toEqual([0]);
    expect(delaysFrom(['24', '72'])).toEqual([0, 24, 72]);
    expect(waitsFrom([0, 24, 72])).toEqual(['24', '72']);
    expect(waitsFrom(undefined)).toEqual([]);
  });

  it('shows hours as days where that is exact enough to read', () => {
    expect(waitHint('24')).toBe('1 day');
    expect(waitHint('72')).toBe('3 days');
    expect(waitHint('36')).toBe('1 day 12 hours');
    expect(waitHint('12')).toBe('At least 24 hours');
  });
});

describe('activation checklist', () => {
  const ready: CampaignFacts = {
    campaign: { delays: [0, 24], enrollments: [{ address: 'buyer@example.test', step: 1, state: 'queued', eligibility: 'eligible', drafts: [{ step: 1, version: 1, decision: 'approved' }, { step: 2, version: 1, decision: 'approved' }] }] },
    mailbox: { spf: true, dkim: true, dmarc: true, connected: true },
    windowSet: true,
    replies: { held: [], complete: true },
  };
  const states = (facts: CampaignFacts) => Object.fromEntries(activationChecklist(facts).map((item) => [item.key, item.done]));

  it('is met only when everything the server checks is in place', () => {
    expect(states(ready)).toEqual({ sequence: true, recipients: true, approvals: true, eligibility: true, sender: true, window: true, replies: true });
  });

  it('marks each missing requirement and says where to resolve it', () => {
    const items = activationChecklist({ campaign: undefined, mailbox: null, windowSet: false, replies: { held: [], complete: true } });
    expect(items.every((item) => !item.done)).toBe(true);
    expect(items.filter((item) => item.key !== 'replies').every((item) => item.resolve !== null)).toBe(true);
    expect(items.find((item) => item.key === 'sender')?.resolve?.to).toBe('/settings/senders');
    expect(items.find((item) => item.key === 'sequence')?.resolve?.to).toBe('sequence');
  });

  it('counts only the newest version of a step as approved', () => {
    const edited = structuredClone(ready);
    edited.campaign!.enrollments[0]!.drafts.unshift({ step: 1, version: 2, decision: 'pending' });
    expect(states(edited).approvals).toBe(false);
    expect(activationChecklist(edited).find((item) => item.key === 'approvals')?.detail).toContain('1 of 2');
  });

  it('counts only kinds that are fetched as sources that can be fetched', () => {
    const sources = [{ kind: 'manual', blockedReason: null }, { kind: 'webhook', blockedReason: null }, { kind: 'rss', blockedReason: 'live_use_disabled' }, { kind: 'ted', blockedReason: null }];
    expect(fetchableSources(sources)).toHaveLength(1);
  });

  it('says why a recipient is not eligible', () => {
    const blocked = structuredClone(ready);
    blocked.campaign!.enrollments[0]!.eligibility = 'Approve the lead first';
    expect(activationChecklist(blocked).find((item) => item.key === 'eligibility')?.detail).toBe('0 of 1 recipients eligible. Approve the lead first.');
  });

  it('asks for a recipient who is still to be written to and eligible', () => {
    const done = structuredClone(ready);
    done.campaign!.enrollments[0]!.state = 'unsubscribed';
    expect(states(done).recipients).toBe(false);
    const blocked = structuredClone(ready);
    blocked.campaign!.enrollments[0]!.eligibility = 'no_permission';
    expect(states(blocked).eligibility).toBe(false);
  });
});

describe('replies waiting for a decision', () => {
  const facts = (replies: CampaignFacts['replies'], state = 'queued'): CampaignFacts => ({
    campaign: { delays: [0], enrollments: [{ address: 'buyer@example.test', step: 1, state, eligibility: 'eligible', drafts: [{ step: 1, version: 1, decision: 'approved' }] }] },
    mailbox: { spf: true, dkim: true, dmarc: true, connected: true },
    windowSet: true,
    replies,
  });
  const item = (input: CampaignFacts) => activationChecklist(input).find((entry) => entry.key === 'replies')!;

  it('blocks activation for a recipient whose reply is held, whichever campaign it answered', () => {
    const found = item(facts({ held: ['buyer@example.test'], complete: true }));
    expect(found.done).toBe(false);
    expect(found.detail).toContain('buyer@example.test');
    expect(found.resolve?.to).toBe('/inbox');
  });

  it('ignores a held reply from someone else', () => {
    expect(item(facts({ held: ['other@example.test'], complete: true })).done).toBe(true);
  });

  it('says it could not tell, instead of saying there is none', () => {
    for (const replies of [null, { held: [], complete: false }]) {
      const found = item(facts(replies));
      expect(found).toMatchObject({ done: false, unknown: true });
    }
  });

  it('still names a held reply of a recipient the sequence has stopped for', () => {
    const found = item(facts({ held: ['buyer@example.test'], complete: true }, 'replied'));
    expect(found.detail).toContain('waiting for a decision');
    expect(found.resolve?.to).toBe('/inbox');
  });
});

describe('unsaved form drafts', () => {
  const store = (entries: Record<string, string> = {}) => {
    const held = new Map(Object.entries(entries));
    const value: Store = {
      get length() {
        return held.size;
      },
      key: (index) => [...held.keys()][index] ?? null,
      getItem: (key) => held.get(key) ?? null,
      setItem: (key, text) => void held.set(key, text),
      removeItem: (key) => void held.delete(key),
    };
    return { value, keys: () => [...held.keys()].sort() };
  };

  it('are kept apart by sign-in session, person and workspace', () => {
    const key = draftKey('1', 'u1', 'w1', 'entry');
    expect(new Set([key, draftKey('2', 'u1', 'w1', 'entry'), draftKey('1', 'u2', 'w1', 'entry'), draftKey('1', 'u1', 'w2', 'entry')]).size).toBe(4);
  });

  it('are all removed on sign-out, and a new session starts that no other tab writes into', () => {
    const local = store();
    const tab = store({ [draftKey('0', 'u1', 'w1', 'entry')]: 'x', invite: 'kept' });
    endDrafts(local.value, tab.value);
    expect(tab.keys()).toEqual(['invite']);
    expect(local.value.getItem('drafts.session')).not.toBeNull();
    expect(local.value.getItem('drafts.session')).not.toBe('0');
  });

  it('of another person or an ended session are removed when the app opens', () => {
    const mine = draftKey('2', 'u1', 'w1', 'entry');
    const elsewhere = draftKey('2', 'u1', 'w2', 'entry');
    const tab = store({ [mine]: 'a', [elsewhere]: 'b', [draftKey('2', 'u2', 'w1', 'entry')]: 'c', [draftKey('1', 'u1', 'w1', 'entry')]: 'd', invite: 'kept' });
    purgeDrafts(tab.value, '2', 'u1');
    expect(tab.keys()).toEqual([mine, elsewhere, 'invite'].sort());
  });
});

describe('choice cards', () => {
  it('describes exactly the providers and sources that can be added', () => {
    expect(PROVIDER_CHOICES.map((choice) => choice.value)).toEqual(['openai', 'anthropic', 'openrouter', 'xai', 'ollama', 'openai_compatible']);
    expect(SOURCE_CHOICES.map((choice) => choice.value)).toEqual([...SOURCE_KINDS]);
  });

  it('claims no live use for what is disabled or unvalidated', () => {
    for (const choice of PROVIDER_CHOICES.slice(0, 4)) expect(choice.availability).toContain('Cannot be enabled yet');
    expect(REAL_CREDENTIALS_PERMITTED).toBe(false);
    expect(RSS_LIVE_ENABLED).toBe(false);
    expect(SOURCE_CHOICES.find((choice) => choice.value === 'rss')?.availability).toContain('disabled');
    expect(SOURCE_CHOICES.find((choice) => choice.value === 'website')?.availability).toContain('not available');
    expect(SOURCE_CHOICES.find((choice) => choice.value === 'ted')?.availability).toContain('server operator');
  });
});
