/** The email sequence as entered step by step. Stored as hours after the previous message, the first at zero. */
export const MAX_STEPS = 10;
export const MIN_WAIT = 24;
export const MAX_WAIT = 8760;

export const delaysFrom = (waits: readonly string[]): number[] => [0, ...waits.map(Number)];

export const waitsFrom = (delays: readonly number[] | undefined): string[] => (delays ?? []).slice(1).map(String);

const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;

export function waitHint(value: string): string {
  const hours = Number(value);
  if (!Number.isInteger(hours) || hours < MIN_WAIT || hours > MAX_WAIT) return `At least ${MIN_WAIT} hours`;
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return rest ? `${count(days, 'day')} ${count(rest, 'hour')}` : count(days, 'day');
}
