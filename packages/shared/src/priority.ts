/**
 * PG-12: the order of signals in the feed, by these rules:
 * ICP match, then age band, then type group, then date, then identifier.
 * Pure. An order with reasons: no score, and nothing about whether anyone may be contacted.
 */
import { SIGNAL_TYPES, type SignalType } from './signals.js';

export interface Prioritizable {
  id: string;
  type: string | null;
  eventAt: Date | null;
  retrievedAt: Date;
  /** `null` while unknown. */
  icp: 'match' | 'no_match' | null;
}

export interface Priority {
  id: string;
  reasons: string[];
}

const DAY = 86_400_000;
/** Lower ranks first. An unknown ICP match ranks above a known mismatch. */
const ICP = { match: [0, 'ICP: match'], unknown: [1, 'ICP: unknown'], no_match: [2, 'ICP: no match'] } as const;
const GROUP: Record<SignalType, 0 | 1 | 2> = {
  public_tender: 0,
  buying_intent: 0,
  hiring: 1,
  expansion: 1,
  funding: 1,
  new_company: 1,
  technology_adoption: 1,
  product_announcement: 2,
};

/** A signal's place: compare `keys` in turn, then the identifier. Lower comes first. */
export interface Rank extends Priority {
  keys: number[];
}

export const compareRanks = (a: Pick<Rank, 'keys' | 'id'>, b: Pick<Rank, 'keys' | 'id'>): number =>
  a.keys.reduce((difference, key, index) => difference || key - b.keys[index]!, 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function rankSignal(signal: Prioritizable, now: Date): Rank {
  const [icp, icpReason] = ICP[signal.icp ?? 'unknown'];
  // The event date if stated, never later than retrieval (as stored).
  const stated = signal.eventAt !== null && signal.eventAt <= signal.retrievedAt;
  const at = (stated ? signal.eventAt! : signal.retrievedAt).getTime();
  // Whole UTC days, so a date without a time does not change band during a day.
  const days = Math.floor(now.getTime() / DAY) - Math.floor(at / DAY);
  const [age, ageReason] = days <= 7 ? [0, 'Within 7 days'] : days <= 30 ? [1, '8 to 30 days old'] : [2, 'Older than 30 days'];
  const type = SIGNAL_TYPES.find((known) => known === signal.type);
  const group = type ? GROUP[type] : 1;
  const name = type?.replaceAll('_', ' ');
  const typeReason = !name
    ? 'Type: unknown, ranked with change events'
    : `Type: ${name}${group === 0 ? ', direct buying intent' : group === 1 ? ', change event' : ''}`;
  return { keys: [icp, age, group, -at], id: signal.id, reasons: [icpReason, `${ageReason} (${stated ? 'event' : 'retrieval'} date)`, typeReason] };
}

/** The same signals and moment give the same order, whatever order they arrive in. */
export function prioritize(signals: readonly Prioritizable[], now: Date): Priority[] {
  return signals
    .map((signal) => rankSignal(signal, now))
    .sort(compareRanks)
    .map(({ id, reasons }) => ({ id, reasons }));
}
