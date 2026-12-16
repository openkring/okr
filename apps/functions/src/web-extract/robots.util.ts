interface Rule { allow: boolean; pattern: string }
interface Group { agents: string[]; rules: Rule[] }

/** The groups of a robots.txt (RFC 9309). Unknown lines are ignored. */
function parseGroups(txt: string): Group[] {
  const groups: Group[] = [];
  let current: Group | undefined;
  for (const raw of txt.split(/\r?\n|\r/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (field === 'user-agent') {
      // consecutive user-agent lines share one group; one after a rule opens the next
      if (!current || current.rules.length > 0) groups.push((current = { agents: [], rules: [] }));
      current.agents.push(value.toLowerCase());
    } else if ((field === 'allow' || field === 'disallow') && current) {
      // an empty Disallow allows everything, so it is kept only as «this group has rules»
      current.rules.push({ allow: field === 'allow' || value === '', pattern: value });
    }
  }
  return groups;
}

/** Robots pattern match without a regular expression: the file is foreign input (no backtracking). */
function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split('*');
  if (!path.startsWith(parts[0])) return false;
  let at = parts[0].length;
  for (let i = 1; i < parts.length; i++) {
    const last = i === parts.length - 1;
    if (last && anchored) return path.length - parts[i].length >= at && path.endsWith(parts[i]);
    const found = path.indexOf(parts[i], at);
    if (found < 0) return false;
    at = found + parts[i].length;
  }
  return !anchored || at === path.length;
}

/** Whether `agent` may read `path`: own group before `*`, longest rule wins, Allow wins a tie. */
export function isPathAllowed(robotsTxt: string, path: string, agent: string): boolean {
  const groups = parseGroups(robotsTxt);
  const name = agent.toLowerCase();
  const own = groups.filter((g) => g.agents.includes(name));
  const rules = (own.length > 0 ? own : groups.filter((g) => g.agents.includes('*'))).flatMap((g) => g.rules);
  let best: Rule | undefined;
  for (const rule of rules) {
    if (rule.pattern === '' || !matches(rule.pattern, path)) continue;
    if (!best || rule.pattern.length > best.pattern.length || (rule.pattern.length === best.pattern.length && rule.allow)) best = rule;
  }
  return best?.allow ?? true;
}
