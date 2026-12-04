/**
 * Planning logic of the spec 1.192 one-off migration of legacy prospect address-log rows. Pure: no Firestore,
 * tested by migrate-prospect-address-activities-1192.test.mjs.
 *
 * Phase 1 (and every app client older than the phase-2 release) logged a prospect address as
 * `<addressOkey>: <channel>/<value>` (create, delete) or `<addressOkey>: <channel> = <value>` (update) — the
 * e-mail in clear, in `activities`, which every member of the tenant can read. Phase 2 writes
 * `prospect.<okey>: <channel>`. This rewrites the old rows to the new format.
 */

const PROSPECT_PREFIX = 'prospect.';

/** The address okey the payload starts with (the text before the first colon), or ''. */
export function leadingKey(payload) {
  if (typeof payload !== 'string') return '';
  const i = payload.indexOf(':');
  return i <= 0 ? '' : payload.slice(0, i).trim();
}

/**
 * The new payload for one row, or null when the row stays: already in the new format, no address doc, or the
 * address does not belong to a prospect. A favourite toggle (`= fav enabled|disabled …`) holds no value and
 * keeps its detail.
 */
export function rewritePayload(payload, address) {
  if (typeof payload !== 'string' || payload.startsWith(PROSPECT_PREFIX)) return null;
  const parentKey = typeof address?.parentKey === 'string' ? address.parentKey : '';
  if (!parentKey.startsWith(PROSPECT_PREFIX) || parentKey.length === PROSPECT_PREFIX.length) return null;
  const rest = payload.slice(payload.indexOf(':') + 1).trim();
  const channel = typeof address.addressChannel === 'string' && address.addressChannel !== ''
    ? address.addressChannel
    : (/^[a-z]+/i.exec(rest)?.[0] ?? '');
  const fav = / = (fav (?:enabled|disabled).*)$/.exec(rest)?.[1];
  return fav ? `${parentKey}: ${channel} = ${fav}` : `${parentKey}: ${channel}`;
}

/**
 * The plan over `activities` rows (`{ id, payload }`) and their address docs by okey: the rows to update, how
 * many stay, and the ids whose address doc no longer exists (unresolvable here; the erasure path still finds
 * them by the e-mail in their payload).
 */
export function planActivities(activities, addressesById) {
  const updates = [];
  const unresolved = [];
  let skipped = 0;
  for (const a of activities) {
    const key = leadingKey(a.payload);
    if (key === '' || String(a.payload).startsWith(PROSPECT_PREFIX)) { skipped++; continue; }
    if (!addressesById.has(key)) { unresolved.push(a.id); continue; }
    const next = rewritePayload(a.payload, addressesById.get(key));
    if (next === null) skipped++;
    else updates.push({ id: a.id, payload: next });
  }
  return { updates, skipped, unresolved };
}

/** `--apply` is the only flag; anything else is an error. Dry run by default. */
export function parseArgs(argv) {
  const unknown = argv.filter((a) => a !== '--apply');
  if (unknown.length) return { error: `unknown argument: ${unknown.join(' ')}` };
  return { apply: argv.includes('--apply') };
}
