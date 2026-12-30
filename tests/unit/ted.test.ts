import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { groupSignals, tedLiveEnabled } from '@osp/shared';
import { loadConfig } from '../../apps/api/src/config.js';
import { TED_FIELDS, mapTedNotice, readTedResponse } from '@osp/shared/ted';

// Synthetic notices in the response shape of TED's published OpenAPI description. Never recorded from TED.
const SOURCE = '00000000-0000-4000-8000-000000000001';
const notice = {
  'publication-number': '900001-2026',
  'notice-title': { deu: 'Lieferung von Büromöbeln für die Musterstadt', eng: 'Office furniture for Sampletown' },
  'publication-date': '2026-12-01+01:00',
  'buyer-country': ['DEU'],
};
const map = (changes: Record<string, unknown> = {}) => mapTedNotice({ ...notice, ...changes }, SOURCE);

describe('the server setting TED_LIVE_ENABLED', () => {
  const api = (value?: string) =>
    loadConfig({ DATABASE_URL: 'postgresql://x', BETTER_AUTH_SECRET: 's', VALKEY_URL: 'redis://x', APP_URL: 'http://localhost:3000', ...(value === undefined ? {} : { TED_LIVE_ENABLED: value }) }).tedLive;

  it('is off unless it is exactly `true`', () => {
    for (const value of [undefined, '', 'false', 'TRUE', 'True', '1', 'yes', 'on', ' true', 'true ']) {
      expect([value, tedLiveEnabled({ TED_LIVE_ENABLED: value }), api(value)]).toEqual([value, false, false]);
    }
    expect([tedLiveEnabled({ TED_LIVE_ENABLED: 'true' }), api('true')]).toEqual([true, true]);
  });

  it('reaches the API and the worker from the deployment, off by default', () => {
    const compose = readFileSync(new URL('../../compose.yaml', import.meta.url), 'utf8');
    const service = (name: string) => compose.split(`\n  ${name}:\n`)[1]!.split(/\n {2}[a-z]+:\n/)[0]!;
    for (const name of ['api', 'worker']) expect(service(name)).toContain('TED_LIVE_ENABLED: ${TED_LIVE_ENABLED:-false}');
    const example = readFileSync(new URL('../../.env.example', import.meta.url), 'utf8');
    expect(example).not.toMatch(/^TED_LIVE_ENABLED=/m);
  });
});

describe('TED notice mapping', () => {
  it('asks only for the fields it maps: no description, contact or tenderer', () => {
    expect(TED_FIELDS).toEqual(['publication-number', 'notice-title', 'publication-date', 'buyer-country']);
  });

  it('maps a notice to a tender signal with its address, date and identifier', () => {
    expect(map()).toEqual({
      sourceId: SOURCE,
      externalId: '900001-2026',
      type: 'public_tender',
      title: 'Office furniture for Sampletown',
      url: 'https://ted.europa.eu/en/notice/900001-2026/html',
      excerpt: null,
      eventDate: '2026-12-01T00:00:00.000Z',
      country: 'DE',
      language: 'en',
    });
  });

  it('takes another language when there is no English title, and says which', () => {
    expect(map({ 'notice-title': { ell: 'Προμήθεια ιατρικού εξοπλισμού' }, 'buyer-country': ['GRC'] })).toMatchObject({
      title: 'Προμήθεια ιατρικού εξοπλισμού',
      language: 'el',
      country: 'GR',
    });
    expect(map({ 'notice-title': { pol: 'Usługi', fra: 'Entretien des espaces verts' } })).toMatchObject({ language: 'fr' });
    expect(map({ 'notice-title': { zzz: 'Unlabelled title' } })).toMatchObject({ title: 'Unlabelled title', language: null });
  });

  it('leaves what is not stated or not understood unknown', () => {
    expect(mapTedNotice({ 'publication-number': '900002-2026', 'notice-title': { eng: 'Cleaning' } }, SOURCE)).toMatchObject({ eventDate: null, country: null });
    expect(map({ 'buyer-country': ['XYZ'], 'publication-date': '2026-02-30' })).toMatchObject({ country: null, eventDate: null });
    // A joint purchase has no one country.
    expect(map({ 'buyer-country': ['DEU', 'FRA'] })?.country).toBeNull();
    expect(map({ 'buyer-country': ['DEU', 'DEU'] })?.country).toBe('DE');
    expect(map({ 'buyer-country': 'DEU' })?.country).toBeNull();
    expect(map({ 'buyer-country': ['constructor'] })?.country).toBeNull();
    expect(map({ 'publication-date': '2026-12-01T23:00:00' })?.eventDate).toBeNull();
    expect(map({ 'publication-date': '2026-12-01Z' })?.eventDate).toBe('2026-12-01T00:00:00.000Z');
  });

  it('writes one identifier for a padded number and builds the address itself', () => {
    const padded = map({ 'publication-number': '00900001-2026', links: { html: 'https://elsewhere.example/x' } });
    expect(padded).toMatchObject({ externalId: '900001-2026', url: 'https://ted.europa.eu/en/notice/900001-2026/html' });
  });

  it.each([
    ['no number', { 'publication-number': undefined }],
    ['a number that is not one', { 'publication-number': '../900001-2026' }],
    ['zero', { 'publication-number': '000-2026' }],
    ['no title', { 'notice-title': {} }],
    ['a blank title', { 'notice-title': { eng: '   ' } }],
    ['a title that is not a language map', { 'notice-title': 'x' }],
  ])('refuses a notice with %s', (_name, changes) => {
    expect(map(changes)).toBeNull();
  });

  it.each([null, undefined, 'notice', 3, []])('refuses %j', (value) => {
    expect(mapTedNotice(value, SOURCE)).toBeNull();
  });

  it('never imports contact persons, descriptions or other fields', () => {
    const signal = map({
      'description-proc': { eng: 'Contact Erika Beispiel' },
      'organisation-email-buyer': ['erika@musterstadt.example'],
      'winner-name': { eng: ['Max Beispiel'] },
    });
    expect(signal).toEqual(map());
    expect(JSON.stringify(signal)).not.toContain('Beispiel');
  });

  it('keeps one record for a notice seen twice and keeps different notices apart', () => {
    const groups = groupSignals([map(), map(), map({ 'publication-number': '900003-2026' })].map((report) => report!));
    expect(groups.map((group) => group.signal.externalId)).toEqual(['900001-2026', '900003-2026']);
  });
});

describe('TED search response', () => {
  it('reads the notices and what the response says about its completeness', () => {
    expect(readTedResponse(JSON.stringify({ notices: [notice], totalNoticeCount: 7, timedOut: false }))).toEqual({ notices: [notice], total: 7, timedOut: false });
    expect(readTedResponse('{"notices":[]}')).toEqual({ notices: [], total: null, timedOut: false });
  });

  it.each(['', '<html></html>', '[]', '{}', '{"notices":{}}', 'null'])('refuses %j', (body) => {
    expect(readTedResponse(body)).toBeNull();
  });

  it('refuses more notices than one page', () => {
    expect(readTedResponse(JSON.stringify({ notices: Array(101).fill(notice) }))).toBeNull();
  });
});
