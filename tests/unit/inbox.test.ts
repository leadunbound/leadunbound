/** DEMO synthetic replies. N18 stop phrases and N19 labels. */
import { expect, it } from 'vitest';
import { aiLabel, asksToStop, newText, replyLabel } from '@osp/shared';

const quoted = `Yes, tell me more.

On Mon, 28 Dec 2026 Demo Sender <demo@example.test> wrote:
> Would a demo help?
> DEMO · Demo Sender · Demo Works · Unsubscribe: https://demo.example.test/api/v1/unsubscribe/x`;

it('recognises each approved stop phrase', () => {
  for (const text of ['Unsubscribe', 'Please STOP emailing me.', 'remove me from this list', 'Do not\ncontact me again', 'Don’t contact me']) {
    expect(asksToStop('', text), text).toBe(true);
  }
  expect(asksToStop('unsubscribe', '')).toBe(true);
});
it('does not read our own quoted footer as the recipient asking to stop', () => {
  expect(newText(quoted)).toBe('Yes, tell me more.');
  expect(asksToStop('Re: DEMO', quoted)).toBe(false);
  expect(asksToStop('', 'Sounds good\n-----Original Message-----\nunsubscribe link')).toBe(false);
  expect(asksToStop('', 'Sounds good\nDEMO · Demo Sender · Demo Works · Unsubscribe: https://demo.example.test/x')).toBe(false);
  expect(asksToStop('', 'Who removed the meeting?')).toBe(false);
});
it('labels without a model: bounce, stop, automatic answer, otherwise uncertain', () => {
  const mail = { subject: 'Re: DEMO', text: 'Maybe later', autoSubmitted: false, bounce: null };
  expect(replyLabel(mail)).toBe('uncertain');
  expect(replyLabel({ ...mail, autoSubmitted: true })).toBe('out_of_office');
  expect(replyLabel({ ...mail, autoSubmitted: true, text: 'unsubscribe' })).toBe('unsubscribe');
  expect(replyLabel({ ...mail, bounce: { permanent: true } })).toBe('bounce');
});
it('accepts a model label only when supported', () => {
  expect(aiLabel({ status: 'supported', value: 'interested' })).toBe('interested');
  for (const status of ['inferred', 'missing', 'contradictory']) expect(aiLabel({ status, value: 'interested' })).toBe('uncertain');
  expect(aiLabel({ status: 'supported', value: 'buy now' })).toBe('uncertain');
});
