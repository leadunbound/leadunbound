/** Logic of the ICP pickers. They only change how values are entered: what is stored and matched is the same. */

/** ISO 3166-1 alpha-2. A code outside this list that is already stored, or typed as two letters, is kept. */
export const COUNTRY_CODES: readonly string[] = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
  'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
  'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
  'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ ' +
  'NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
  'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ ' +
  'UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
).split(' ');

const names = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' });

/** Any other code is shown as it is: `UK` must not pass for `GB`, which it does not match. */
export const countryName = (code: string): string => (COUNTRY_CODES.includes(code) ? (names.of(code) ?? code) : code);

/** The canonical code for a typed name or code, or `null` when it is neither. */
export function countryOf(text: string): string | null {
  const typed = text.trim().toLowerCase();
  if (!typed) return null;
  const named = COUNTRY_CODES.find((code) => countryName(code).toLowerCase() === typed);
  return named ?? (/^[a-z]{2}$/.test(typed) ? typed.toUpperCase() : null);
}

/** An exact code first, then names that start with the text, then names that contain it. */
export function searchCountries(text: string, chosen: readonly string[], limit = 8): string[] {
  const typed = text.trim().toLowerCase();
  if (!typed) return [];
  const rank = (code: string) => {
    const name = countryName(code).toLowerCase();
    return code.toLowerCase() === typed || name === typed ? 0 : name.startsWith(typed) ? 1 : name.includes(typed) ? 2 : null;
  };
  return COUNTRY_CODES.filter((code) => !chosen.includes(code))
    .map((code) => ({ code, rank: rank(code) }))
    .filter((found): found is { code: string; rank: number } => found.rank !== null)
    .sort((a, b) => a.rank - b.rank || countryName(a.code).localeCompare(countryName(b.code), 'en'))
    .slice(0, limit)
    .map((found) => found.code);
}

/** The server's limits (packages/shared/src/icp.ts); it enforces them. */
export const MAX_VALUES = 50;
export const MAX_VALUE_LENGTH = 100;

/** One value per line, so commas stay. A repeat in any case is ignored: the first spelling wins. */
export function addTags(tags: readonly string[], text: string): string[] {
  const next = [...tags];
  for (const value of text.split('\n').map((line) => line.trim()).filter(Boolean)) {
    if (next.length >= MAX_VALUES) break;
    if (!next.some((held) => held.toLowerCase() === value.toLowerCase())) next.push(value);
  }
  return next;
}

export const SIZE_PRESETS = ['1-10', '11-50', '51-200', '201-500', '501-1000', '1001-5000', '5001+'] as const;
