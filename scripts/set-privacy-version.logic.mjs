/** Pure planning logic of set-privacy-version.mjs. */
export const SECTION_ID = 'privacy18changes';
const STAND = /Stand dieser Version: [^<]*?\.(?=<\/p>)/g;

/** `2.1.0` + `2026-12-24` → the line of chapter 18 and the value of `app-config.privacyPolicyVersion` (YYYY-MM). */
export function versionTexts(version, date) {
  const [y, m, d] = date.split('-');
  return { line: `Stand dieser Version: ${version} / ${d}.${m}.${y}.`, policyVersion: `${y}-${m}` };
}

export function planSection(doc, line) {
  if (!doc) return { action: 'warn', reason: 'section not found' };
  if (doc.isArchived) return { action: 'warn', reason: 'archived, not touched' };
  const blocks = doc.properties?.blocks ?? [];
  const found = blocks.flatMap((b) => b.html?.match(STAND) ?? []);
  if (found.length !== 1) return { action: 'warn', reason: `expected one line «Stand dieser Version», found ${found.length}` };
  if (found[0] === line) return { action: 'skip', reason: line };
  return {
    action: 'update',
    reason: `«${found[0]}» → «${line}»`,
    blocks: blocks.map((b) => (b.html?.includes(found[0]) ? { ...b, html: b.html.replace(found[0], () => line) } : b)),
  };
}

/** A tenant without a version asks nobody to accept, by design: it stays empty. */
export function planConfig(config, policyVersion) {
  const current = config?.privacyPolicyVersion ?? '';
  if (current === '') return { action: 'skip', reason: 'declares no version' };
  if (current === policyVersion) return { action: 'skip', reason: policyVersion };
  return { action: 'update', reason: `${current} → ${policyVersion}` };
}

export function parseArgs(args) {
  const flags = args.filter((a) => a.startsWith('--'));
  const [version, date, ...rest] = args.filter((a) => !a.startsWith('--'));
  const unknown = [...flags.filter((f) => f !== '--apply' && f !== '--ask-members'), ...rest];
  if (unknown.length) return { error: `Unknown argument: ${unknown.join(' ')}` };
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) return { error: 'First argument: the version, e.g. 2.1.0' };
  const day = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== date) {
    return { error: 'Second argument: the date as yyyy-mm-dd' };
  }
  return { version, date, apply: flags.includes('--apply'), askMembers: flags.includes('--ask-members') };
}
