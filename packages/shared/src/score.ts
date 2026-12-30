/**
 * ADR-007 (accepted 2026-12-28): the deterministic lead score. Pure. It ranks leads for a person to review and grants
 * nothing: not qualification by AI, not identity confidence, not verification and not eligibility, which stay apart.
 * Data quality counts what is recorded; a recorded email address is neither verified nor permitted.
 */
import type { IcpOutcome } from './icp-match.js';
import type { SignalType } from './signals.js';

export interface ScoreFacts {
  fit: IcpOutcome;
  signals: ReadonlyArray<{ type: string | null; datedAt: Date }>;
  recorded: { jobTitle: boolean; company: boolean; country: boolean; email: boolean };
}

export interface ScoreComponent {
  name: 'fit' | 'intent' | 'recency' | 'data_quality';
  weight: number;
  /** `null` while unknown, which counts 0. */
  value: number | null;
  reason: string;
}

export interface Score {
  total: number;
  band: 'priority' | 'review' | 'low';
  components: ScoreComponent[];
  unknown: ScoreComponent['name'][];
}

const PRIORITY = 80;
const REVIEW = 60;
const INTENT: Record<SignalType, number> = {
  public_tender: 100,
  buying_intent: 100,
  hiring: 60,
  expansion: 60,
  funding: 60,
  new_company: 60,
  technology_adoption: 60,
  product_announcement: 30,
};
const RECORDED = { jobTitle: 'job title', company: 'company', country: 'company country', email: 'email address' } as const;
const DAY = 86_400_000;
const day = (date: Date) => Math.floor(date.getTime() / DAY);

export function scoreLead({ fit, signals, recorded }: ScoreFacts, now: Date): Score {
  const strongest = signals
    .flatMap((signal) => (signal.type && signal.type in INTENT ? [{ type: signal.type as SignalType, value: INTENT[signal.type as SignalType] }] : []))
    .sort((a, b) => b.value - a.value)[0];
  const age = signals.length ? day(now) - Math.max(...signals.map((signal) => day(signal.datedAt))) : null;
  const held = (Object.keys(RECORDED) as Array<keyof typeof RECORDED>).filter((key) => recorded[key]);

  const components: ScoreComponent[] = [
    { name: 'fit', weight: 45, value: fit === 'unknown' ? null : fit === 'match' ? 100 : 0, reason: { match: 'Matches the ICP', no_match: 'Does not match the ICP', unknown: 'ICP fit is unknown' }[fit] },
    { name: 'intent', weight: 30, value: strongest?.value ?? null, reason: strongest ? `Strongest signal: ${strongest.type.replaceAll('_', ' ')}` : 'No signal of a known type' },
    { name: 'recency', weight: 15, value: age === null ? null : age <= 7 ? 100 : age <= 30 ? 60 : 20, reason: age === null ? 'No dated signal' : `Newest signal is ${age} ${age === 1 ? 'day' : 'days'} old` },
    { name: 'data_quality', weight: 10, value: held.length * 25, reason: held.length ? `Recorded: ${held.map((key) => RECORDED[key]).join(', ')}` : 'Nothing recorded' },
  ];
  // Whole numbers throughout, so a half rounds up.
  const total = Math.floor((components.reduce((sum, one) => sum + one.weight * (one.value ?? 0), 0) + 50) / 100);
  const unknown = components.filter((one) => one.value === null).map((one) => one.name);
  const band = total >= PRIORITY && !unknown.length ? 'priority' : total >= REVIEW ? 'review' : 'low';
  return { total, band, components, unknown };
}
