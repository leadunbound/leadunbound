export const ROBOTS_AGENT = 'leadunbound';
/** The name before the rename. Sites may have written rules for it, and those still hold. */
const ROBOTS_AGENTS = [ROBOTS_AGENT, 'opensalesplatform'];

interface Rule {
  allow: boolean;
  pattern: string;
}

/** One spelling for comparison (RFC 9309): non-ASCII is percent-encoded and unreserved characters are not. */
const comparable = (value: string) =>
  value.replace(/%[0-9a-f]{2}|\P{ASCII}+/giu, (match) => {
    if (!match.startsWith('%')) return encodeURIComponent(match);
    const character = String.fromCharCode(Number.parseInt(match.slice(1), 16));
    return /[A-Za-z0-9._~-]/.test(character) ? character : match.toUpperCase();
  });

/** `*` matches any run and a final `$` anchors the end. No regular expression: the pattern is untrusted. */
function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const [first = '', ...parts] = (anchored ? pattern.slice(0, -1) : pattern).split('*');
  if (!path.startsWith(first)) return false;
  const last = anchored ? parts.pop() : undefined;
  let at = first.length;
  for (const part of parts) {
    const found = path.indexOf(part, at);
    if (found === -1) return false;
    at = found + part.length;
  }
  if (!anchored) return true;
  if (last === undefined) return at === path.length;
  return path.length - last.length >= at && path.endsWith(last);
}

/** The groups naming the agent, otherwise those for `*`. */
function rulesFor(file: string, agent: string): Rule[] {
  const named: Rule[] = [];
  const others: Rule[] = [];
  let namesUs = false;
  // What the current group names, kept as flags: a file may list very many agents.
  let ours = false;
  let anyone = false;
  let inRules = false;
  for (const line of file.replace(/^\ufeff/, '').split(/\r\n|\r|\n/)) {
    const content = line.split('#', 1)[0]!;
    const colon = content.indexOf(':');
    if (colon === -1) continue;
    const key = content.slice(0, colon).trim().toLowerCase();
    const value = content.slice(colon + 1).trim();
    if (key === 'user-agent') {
      if (inRules) ours = anyone = false;
      inRules = false;
      ours ||= value.toLowerCase() === agent;
      anyone ||= value === '*';
      namesUs ||= ours;
    } else if (key === 'allow' || key === 'disallow') {
      inRules = true;
      if (!value) continue;
      const rule = { allow: key === 'allow', pattern: comparable(value) };
      if (ours) named.push(rule);
      else if (anyone) others.push(rule);
    }
  }
  return namesUs ? named : others;
}

/** The longest matching rule decides; `Allow` wins a tie. */
function decide(rules: Rule[], path: string): boolean {
  let best: Rule | undefined;
  for (const rule of rules) {
    const stronger = !best || rule.pattern.length > best.pattern.length || (rule.pattern.length === best.pattern.length && rule.allow);
    if (stronger && matches(rule.pattern, path)) best = rule;
  }
  return best?.allow ?? true;
}

/** Allowed only if it is allowed under every name we have used, so a rename never opens a path. */
export function robotsAllow(file: string, pathAndQuery: string): boolean {
  const path = comparable(pathAndQuery);
  return ROBOTS_AGENTS.every((agent) => decide(rulesFor(file, agent), path));
}
