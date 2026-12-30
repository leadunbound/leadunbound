/** A rate with no denominator is unknown, not zero. */
export const share = (part: number, whole: number): string => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : 'Unknown share');
