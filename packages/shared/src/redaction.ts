// Best effort only: these are the recognisable formats. Free text can hold other secrets.
const PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|rk|pk)[-_][A-Za-z0-9_-]{16,}/g,
  /\bxai-[A-Za-z0-9]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/g,
];

/** Replaces recognised key formats in every string of a JSON value. */
export function redactSecrets<T>(value: T): T {
  if (typeof value === 'string') return PATTERNS.reduce<string>((text, pattern) => text.replace(pattern, '[redacted]'), value) as T;
  if (Array.isArray(value)) return value.map(redactSecrets) as T;
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, redactSecrets(entry)])) as T;
}
