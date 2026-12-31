/** What is taken out of free text before a model sees it. No framework imports, so that it can be tested alone. */
// Both look behind, so that a match is tried once where a run begins and the time stays in proportion to the text.
const ADDRESS = /(?<![^\s@<>(),;:"\\[\]])[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+/gu;
const DOMAIN = /(?<![\p{L}\p{N}-]|[\p{L}\p{N}-]\.)(?:https?:\/\/)?(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?:\/\S*)?/giu;

/**
 * Free text from a source may name the person or the company. Addresses, domains and the names on record are taken
 * out. A name written any other way cannot be found, which the review records.
 */
export function withoutNames(text: string, names: Array<string | null | undefined>): string {
  const known = names.flatMap((name) => (name && name.trim().length > 1 ? [name.trim()] : [])).sort((a, b) => b.length - a.length);
  let out = text.replace(ADDRESS, '[removed]').replace(DOMAIN, '[removed]');
  for (const name of known) out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'giu'), '[removed]');
  return out;
}
