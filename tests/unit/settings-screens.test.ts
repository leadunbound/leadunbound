import { describe, expect, it } from 'vitest';
import {
  RETENTION_FIELDS,
  SOURCE_KINDS,
  addressOfWebhook,
  canFetch,
  isExternal,
  lastRunText,
  retentionChange,
  type Retention, coverageRows } from '../../apps/web/src/lib/settings.js';

const current: Retention = { excerptDays: 30, signalDays: 180, keptSignalMonths: 24, companyMonths: 24, contactMonths: 12, processingRecordMonths: 36 };
const form = (more: Record<string, string> = {}) => ({ ...Object.fromEntries(Object.entries(current).map(([name, value]) => [name, String(value)])), ...more });

describe('retention periods', () => {
  it('offers the six periods with the approved maximums', () => {
    expect(RETENTION_FIELDS.map(({ name, max }) => [name, max])).toEqual([
      ['excerptDays', 90],
      ['signalDays', 180],
      ['keptSignalMonths', 24],
      ['companyMonths', 24],
      ['contactMonths', 12],
      ['processingRecordMonths', 36],
    ]);
  });

  it('sends only what changed', () => {
    expect(retentionChange(current, form())).toEqual({ values: {}, shortened: [] });
    expect(retentionChange(current, form({ excerptDays: '45' }))).toEqual({ values: { excerptDays: 45 }, shortened: [] });
  });

  it('names what is shortened, so that it can be confirmed', () => {
    const change = retentionChange(current, form({ excerptDays: '60', signalDays: '90' }));
    expect(change.values).toEqual({ excerptDays: 60, signalDays: 90 });
    expect(change.shortened.map((field) => field.name)).toEqual(['signalDays']);
  });
});

describe('sources', () => {
  it('knows the kinds that need a terms review and those that are fetched', () => {
    expect(SOURCE_KINDS).toEqual(['manual', 'website', 'rss', 'ted', 'webhook']);
    expect(SOURCE_KINDS.filter(isExternal)).toEqual(['website', 'rss', 'ted']);
    expect(SOURCE_KINDS.filter(canFetch)).toEqual(['rss', 'ted']);
  });

  it('says how the last fetch went', () => {
    expect(lastRunText(null)).toBe('Never fetched');
    expect(lastRunText({ status: 'succeeded', error: null, at: '2026-12-27T10:00:00.000Z' })).toMatch(/^Succeeded/);
    expect(lastRunText({ status: 'failed', error: 'http_error', at: '2026-12-27T10:00:00.000Z' })).toContain('http error');
  });

  it('gives the full address a sender posts to', () => {
    expect(addressOfWebhook('http://localhost:3000', '/api/v1/workspaces/w/webhooks/signals/s')).toBe('http://localhost:3000/api/v1/workspaces/w/webhooks/signals/s');
  });
});

describe('records per country', () => {
  const coverage = [
    { country: 'DE', records: 3, unknown: { type: 1, eventDate: 0, language: 3 } },
    { country: null, records: 1, unknown: { type: 1, eventDate: 1, language: 1 } },
  ];

  it('shows each country with its records and the share of each unknown field', () => {
    expect(coverageRows(coverage)).toEqual([
      { country: 'DE', records: '3 (75%)', type: '1 (33%)', eventDate: '0 (0%)', language: '3 (100%)' },
      { country: 'Unknown', records: '1 (25%)', type: '1 (100%)', eventDate: '1 (100%)', language: '1 (100%)' },
    ]);
  });

  it('has no row, and no invented share, for a source with no records', () => {
    expect(coverageRows([])).toEqual([]);
  });
});
