// The on/off switch of the step-up check (spec 1.228, Plan F): one Firestore doc, `security-counters/stepUp`,
//   { enforce: boolean, at: ISO UTC string }
// It carries no `expireAt`: the collection has a TTL on that field and the switch must not expire.
// apps/functions/src/_shared/step-up.ts reads it (cached 60 s); no doc means «observe» (only log).

export const STEP_UP_DOC = 'security-counters/stepUp';
export const COMMANDS = ['on', 'off', 'status'];

/** the doc for `on` / `off` */
export function stepUpDoc(enforce, now = new Date()) {
  return { enforce: enforce === true, at: now.toISOString() };
}

/** what a stored doc means: `enforce` only for a doc with enforce === true */
export function describeStepUp(doc) {
  if (!doc || typeof doc !== 'object') return 'observe (no switch set: a stale sign-in is only logged)';
  const at = typeof doc.at === 'string' ? ` since ${doc.at}` : '';
  return doc.enforce === true ? `enforce${at}` : `observe${at}`;
}

/** parses `on|off|status [--dry-run]`; returns { cmd, dryRun } or { error } */
export function parseStepUpArgs(argv) {
  const dryRun = argv.includes('--dry-run');
  const rest = argv.filter((a) => a !== '--dry-run');
  const [cmd, ...extra] = rest;
  if (!COMMANDS.includes(cmd) || extra.length) return { error: 'usage: security-step-up.mjs on|off|status [--dry-run]' };
  return { cmd, dryRun };
}

/**
 * Runs the command on a store { read(), write(doc) }. `status` never writes; `--dry-run` writes nothing.
 * Resolves { doc?, written, message }.
 */
export async function runStepUp(store, { cmd, dryRun }, now = new Date()) {
  if (cmd === 'status') {
    const doc = await store.read();
    return { doc, written: false, message: `step-up: ${describeStepUp(doc)}` };
  }
  const doc = stepUpDoc(cmd === 'on', now);
  if (dryRun) return { doc, written: false, message: `dry run: would write ${JSON.stringify(doc)}` };
  await store.write(doc);
  return { doc, written: true, message: `step-up: ${describeStepUp(doc)}` };
}
