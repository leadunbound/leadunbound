import { describe, expect, it } from 'vitest';
import { activityQuery, actorText, eventLabel, eventTypes, recordKinds, recordLink, type Activity } from '../../apps/web/src/lib/activity.js';

const entry = (more: Partial<Activity> = {}): Activity => ({
  id: 'e1',
  at: '2026-12-28T10:00:00.000Z',
  type: 'signal.created',
  actorId: 'u1',
  entity: { type: 'signal', id: 's1', removed: false },
  ...more,
});

describe('activity wording', () => {
  it('names events in words, and shows one it does not know as its own name', () => {
    expect(eventLabel('agent.run')).toBe('Agent run');
    expect(eventLabel('signal.created')).toBe('Signal added');
    expect(eventLabel('something.new_thing')).toBe('Something new thing');
  });

  it('says who, without inventing a name', () => {
    const names = new Map([['u1', 'Synthetic Person']]);
    expect(actorText(entry(), names, 'u1')).toBe('You');
    expect(actorText(entry(), names, 'u2')).toBe('Synthetic Person');
    expect(actorText(entry({ actorId: 'gone' }), names, 'u2')).toBe('A former member');
    expect(actorText(entry({ actorId: null, trigger: 'schedule' }), names, 'u2')).toBe('Scheduled');
    expect(actorText(entry({ actorId: null }), names, 'u2')).toBe('Not recorded');
  });
});

describe('what a member is offered', () => {
  it('lists only the events and records a member can see', () => {
    for (const hidden of ['invitation.created', 'suppression.added', 'source.created', 'website.read', 'contacts.exported', 'contact.erased']) {
      expect(eventTypes('member')).not.toContain(hidden);
      expect(eventTypes('admin')).toContain(hidden);
    }
    expect(recordKinds('member')).not.toContain('signal_source');
    expect(recordKinds('owner')).toContain('invitation');
  });

  it('links a record only where the person can open it', () => {
    expect(recordLink(entry({ entity: { type: 'agent', id: 'a1', removed: false } }), 'member')).toBe('/agents/a1/overview');
    expect(recordLink(entry({ entity: { type: 'contact', id: 'c1', removed: false } }), 'member')).toBe('/leads/c1');
    expect(recordLink(entry({ entity: { type: 'signal_source', id: 's1', removed: false } }), 'member')).toBeNull();
    expect(recordLink(entry({ entity: { type: 'signal_source', id: 's1', removed: false } }), 'admin')).toBe('/settings/integrations');
    expect(recordLink(entry({ entity: { type: 'job', id: 'j1', removed: false } }), 'owner')).toBeNull();
    expect(recordLink(entry({ entity: { type: 'agent', id: 'a1', removed: true } }), 'owner')).toBeNull();
  });
});

describe('the request', () => {
  it('sends the filters that are set, and the cursor', () => {
    const none = { type: '', actorId: '', entityType: '', from: '', to: '' };
    expect(activityQuery(none)).toBe('');
    expect(activityQuery({ ...none, type: 'agent.run', from: '2026-12-01' })).toBe('?type=agent.run&from=2026-12-01');
    expect(activityQuery(none, 'abc')).toBe('?cursor=abc');
  });
});
