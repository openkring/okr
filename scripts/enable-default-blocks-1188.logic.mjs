/**
 * Pure logic of `enable-default-blocks-1188.mjs` (spec 1.188, UHU on by default). No Firestore here.
 *
 * "What is on by default" comes from the same pure util the feature picker's first save uses
 * (`defaultOnBlockIds` in `libs/tenant/util/src/lib/core-bootstrap.util.ts`: every `defaultOn` block plus its
 * `dependsOn` closure), loaded through jiti so the script cannot drift from the catalogue.
 */
import { createJiti } from 'jiti';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { interopDefault: true });
const { defaultOnBlockIds } = await jiti.import(path.join(ROOT, 'libs/tenant/util/src/lib/core-bootstrap.util.ts'));

export { defaultOnBlockIds };

export function parseArgs(argv) {
  const out = { apply: false, tenant: undefined };
  for (const a of argv) {
    if (a === '--apply') out.apply = true;
    else if (a.startsWith('--tenant=')) out.tenant = a.slice('--tenant='.length);
    else return { ...out, error: `Unknown argument: ${a}` };
  }
  return out;
}

/**
 * What to do for one tenant.
 *  - no `enabledFeatures` array: the tenant has every feature on already, so it is left untouched (skip);
 *  - otherwise `add` lists each default-on block AND dependency not yet stored (`chat` for `uhu`), and `enable`
 *    the default-on blocks whose closure is incomplete — the ids to hand to the picker's enable path, which
 *    pulls the dependencies itself.
 */
export function planTenant(catalogue, tenant) {
  const stored = tenant.enabledFeatures;
  if (!Array.isArray(stored)) return { id: tenant.id, action: 'skip', reason: 'no enabledFeatures (all features on)', add: [], enable: [] };
  const wanted = defaultOnBlockIds(catalogue);
  const add = wanted.filter((id) => !stored.includes(id));
  if (add.length === 0) return { id: tenant.id, action: 'skip', reason: 'already enabled', add: [], enable: [] };
  const roots = catalogue.filter((b) => b.defaultOn === true).map((b) => b.id);
  const closureOf = (id) => defaultOnBlockIds(catalogue.map((b) => ({ ...b, defaultOn: b.id === id })));
  const enable = roots.filter((id) => closureOf(id).some((x) => add.includes(x)));
  return { id: tenant.id, action: 'enable', reason: `adds ${add.join(', ')}`, add, enable };
}

/**
 * The end-of-run tally of `--apply`: `results` is one `{ id, status: 'done' | 'failed' | 'skipped' }` per tenant.
 * `exitCode` is 1 when any tenant failed, so a half-applied run is never reported as a success.
 */
export function summarize(results) {
  const ids = (status) => results.filter((r) => r.status === status).map((r) => r.id);
  const done = ids('done');
  const failed = ids('failed');
  const skipped = ids('skipped');
  return { done, failed, skipped, exitCode: failed.length > 0 ? 1 : 0 };
}
