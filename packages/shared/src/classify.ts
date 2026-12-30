/**
 * PG-11: the type of a signal. What the source stated, else a valid classifySignal answer, else fixed wording
 * rules. Pure; titles and excerpts are untrusted text that is only searched, never obeyed.
 */
import { type AiTaskOutput, parseAiTaskOutput } from './ai-tasks.js';
import { SIGNAL_TYPES, type SignalType } from './signals.js';

/** Far more than a stored title and excerpt. */
const MAX_TEXT = 4000;

/** English phrases only, matched as whole words. Narrow on purpose: unknown is better than a wrong type. */
const RULES: Record<SignalType, RegExp> = {
  // Not "open positions", which is also a trading term; not job openings that are denied within two words.
  hiring: /(?:is|are|we[’']re|now) hiring|(?<!(?<![\p{L}])(?:no|not|without|zero)(?: \p{L}+){0,2} )job openings?/u,
  expansion: /opens? (?:a )?new (?:office|factory|plant|warehouse|branch|site)|expands? into|expansion into/,
  funding: /funding round|seed round|series [a-e] (?:round|funding)|raises? (?:€|\$|£|eur |usd |gbp )\d/,
  new_company: /newly (?:founded|established|registered) company/,
  product_announcement: /(?:announces|launches|unveils) (?:a |its )?new (?:product|service)/,
  // A "tender offer" is a takeover bid, and a "contract notice period" is about ending a contract.
  public_tender: /call for tenders|invitation to tender|public tender(?!(?:\s+and\s+exchange)?[\s-]+offers?)|contract notice(?!\s+periods?)/,
  buying_intent: /looking for (?:a )?(?:new )?(?:supplier|vendor)|request for (?:quotation|quotes|proposals)/,
  technology_adoption: /migrat(?:es|ing|ed) to|adopt(?:s|ing|ed) a new|rolls? out a new .{0,40}(?:system|platform|software)/,
};
const PATTERNS = SIGNAL_TYPES.map((type) => [type, new RegExp(`(?<![\\p{L}\\p{N}])(?:${RULES[type].source})(?![\\p{L}])`, 'u')] as const);

/** `null` if no rule matches, or rules of two types do. */
export function ruleType(title: string, excerpt: string | null): { type: SignalType; matched: string } | null {
  const text = `${title}\n${excerpt ?? ''}`.slice(0, MAX_TEXT).toLowerCase();
  const found = PATTERNS.flatMap(([type, pattern]) => {
    const match = pattern.exec(text);
    return match ? [{ type, matched: match[0] }] : [];
  });
  return found.length === 1 ? found[0]! : null;
}

export type AiClassification =
  | { status: 'skipped' }
  | { status: 'rejected'; code: 'invalid_schema' | 'unknown_evidence' | 'invalid_type' }
  | ({ status: 'accepted' } & AiTaskOutput<'classifySignal'>);

export interface Classification {
  type: SignalType | null;
  /** Where the type came from; an `ai` type carries its claim status in `ai`. */
  basis: 'stated' | 'ai' | 'rule' | null;
  /** The words a rule matched. */
  matched: string | null;
  ai: AiClassification;
}

const known = (value: string | null) => SIGNAL_TYPES.find((type) => type === value) ?? null;

function readAnswer(output: unknown, evidenceIds: ReadonlySet<string>): AiClassification {
  const parsed = parseAiTaskOutput('classifySignal', output, evidenceIds);
  if (!parsed.ok) return { status: 'rejected', code: parsed.code };
  const { value } = parsed.data.signalType;
  if (value !== null && !known(value)) return { status: 'rejected', code: 'invalid_type' };
  return { status: 'accepted', ...parsed.data };
}

/** `answer` is absent when no provider is configured or no answer arrived. */
export function classifySignal(
  signal: { type: string | null; title: string; excerpt: string | null },
  answer?: { output: unknown; evidenceIds: ReadonlySet<string> },
): Classification {
  const ai: AiClassification = answer ? readAnswer(answer.output, answer.evidenceIds) : { status: 'skipped' };
  const stated = known(signal.type);
  if (stated) return { type: stated, basis: 'stated', matched: null, ai };
  const answered = ai.status === 'accepted' ? known(ai.signalType.value) : null;
  if (answered) return { type: answered, basis: 'ai', matched: null, ai };
  const rule = ruleType(signal.title, signal.excerpt);
  return { type: rule?.type ?? null, basis: rule ? 'rule' : null, matched: rule?.matched ?? null, ai };
}
