/**
 * One-off cleanup for spec 1.193: merges duplicate live address rows (same parentKey + identity) into
 * the oldest one and backfills `collectedBy` on rows that have none. READ-ONLY (dry run) by default;
 * writes only with `--write`.
 *
 * Run:  npx tsx --tsconfig tsconfig.base.json scripts/merge-duplicate-addresses.ts [--tenant=<id>] [--out=<path>] [--write]
 *       (--tsconfig is needed so the `@okr/*` imports inside the lib sources resolve)
 * Requires: gcloud auth application-default login  (or GOOGLE_APPLICATION_CREDENTIALS)
 *
 * Security: the same guard as the onWrite trigger. Only rows whose tenants are all on the parent person/org
 * take part, and every patch is restricted to the parent's tenants. Rows whose parent is missing or that
 * carry a foreign tenant are never merged (counted as "excluded").
 *
 * Privacy: output holds counts, okeys, channels and tenant ids only, never a value, name or note.
 * `--out=<path>` writes the plan as JSON (okeys + channel, no identity string) and REFUSES a path inside
 * the repository.
 *
 * Skipped groups (never merged, reported as counts + okeys):
 *   - postal history/c/o differs: members differ in validFrom, validTo, addressValue2, locationKey or city
 *     (the merge patch carries none of them, so a delete would lose residence history / c/o lines).
 *   - loser referenced: a loser okey is referenced by trainer-profiles.postalAddressKey / bankAddressKey
 *     (no other model field stores an address okey; address-directory is a derived projection). Not repointed.
 *
 * `--tenant=<id>` is applied AFTER planning (plan over all guarded rows, keep groups where some member has the tenant);
 * the backfill is limited to rows of that tenant. `--no-backfill` skips the backfill.
 *
 * Backfill: EVERY backfilled row fires `onAddressChange` (a write to the row), so the expected number of trigger runs
 * equals the "rows to backfill" count printed below. Batches of 400 with a ~1 s pause. The backfill runs even if
 * groups were skipped, because it is independent of the merge and idempotent (rows that have the field are never touched).
 *
 * `--write`: one transaction per group; re-reads survivor + losers and skips the group if any is missing or
 * its updateTime differs from the plan. Then backfills `collectedBy = tenants` on live rows lacking the field
 * (batches of 400). Exit code 1 if any group was skipped.
 */
import '@angular/compiler'; // util-core pulls @angular/common transitively; without this, JIT fails
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { planAddressMerge, type AddressMergeGroup, type MergeRow } from '../libs/shared/util-core/src/lib/address-merge.util';
import { hasAllowedTenant, restrictMergePatch } from '../libs/shared/util-functions/src/lib/address-merge.util';
import { parseParentKey } from '../libs/shared/util-functions/src/lib/address.util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'package.json'));
const { getApps, initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

const args = process.argv.slice(2);
const flag = (name: string): string => args.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=') ?? '';
const WRITE = args.includes('--write');
const tenantFilter = flag('tenant');
const outPath = flag('out');
const NO_BACKFILL = args.includes('--no-backfill');
const resolvedOut = outPath ? path.resolve(outPath.replace(/^~(?=$|\/)/, process.env['HOME'] ?? '~')) : '';
if (resolvedOut) {
  const commonDir = path.resolve(ROOT, execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: ROOT, encoding: 'utf8' }).trim());
  const repoRoots = [ROOT, path.dirname(commonDir)].map((r) => realpathSync(r));
  // realpath the deepest existing ancestor so symlinks and not-yet-existing files are both handled
  let probe = resolvedOut;
  const tail: string[] = [];
  while (probe !== path.dirname(probe)) {
    try { realpathSync(probe); break; } catch { tail.unshift(path.basename(probe)); probe = path.dirname(probe); }
  }
  const realOut = path.join(realpathSync(probe), ...tail);
  if (repoRoots.some((r) => realOut === r || realOut.startsWith(r + path.sep))) {
    console.error(`--out must lie OUTSIDE the repository (${repoRoots.join(' or ')}).`);
    process.exit(1);
  }
}

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();

const bump = (m: Map<string, number>, k: string, n = 1): void => void m.set(k, (m.get(k) ?? 0) + n);
const print = (title: string, m: Map<string, number>): void => {
  console.log(title);
  for (const [k, v] of [...m].sort()) console.log(`  ${k}: ${v}`);
};
const channelOf = (identity: string): string => identity.split('|')[0];

async function loadParentTenants(collection: string): Promise<Map<string, string[]>> {
  const snap = await db.collection(collection).select('tenants').get();
  return new Map(snap.docs.map((d: any) => [d.id, (d.data().tenants as string[] | undefined) ?? []]));
}

async function main(): Promise<void> {
  const [persons, orgs] = await Promise.all([loadParentTenants('persons'), loadParentTenants('orgs')]);
  const allSnap = await db.collection('addresses').get();

  const rows: MergeRow[] = [];
  const rowSnap = new Map<string, { updateTime: any }>();
  const missingCollectedBy: string[] = [];
  const backfillRows: string[] = [];
  let live = 0;
  let excluded = 0;
  let noParentKey = 0;

  for (const d of allSnap.docs) {
    const data = d.data() as Record<string, any>;
    if (data['isArchived']) continue;
    live++;
    if (!Array.isArray(data['collectedBy'])) {
      missingCollectedBy.push(d.id);
      if (!tenantFilter) backfillRows.push(d.id);
    }
    if (tenantFilter && (data['tenants'] ?? []).includes(tenantFilter) && !Array.isArray(data['collectedBy'])) backfillRows.push(d.id);
    const parsed = data['parentKey'] ? parseParentKey(data['parentKey']) : undefined;
    if (!parsed) {
      noParentKey++;
      continue;
    }
    const allowed = (parsed.parentType === 'person' ? persons : orgs).get(parsed.parentId);
    if (!allowed || !hasAllowedTenant(data, allowed)) {
      excluded++;
      continue;
    }
    rows.push({ okey: d.id, createTimeMs: d.createTime.toMillis(), address: data });
    rowSnap.set(d.id, { updateTime: d.updateTime });
  }

  const plan = planAddressMerge(rows, { includePostal: true });
  const byKey = new Map(rows.map((r) => [r.okey, r]));
  // trainer-profiles reference address okeys; load them once
  const referenced = new Map<string, string>();
  const profiles = await db.collection('trainer-profiles').select('postalAddressKey', 'bankAddressKey').get();
  for (const p of profiles.docs) {
    for (const f of ['postalAddressKey', 'bankAddressKey']) {
      const k = p.data()[f];
      if (k) referenced.set(k, `trainer-profiles.${f}`);
    }
  }
  const norm = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const HISTORY_FIELDS = ['validFrom', 'validTo', 'addressValue2', 'locationKey', 'city'];
  const skippedHistory: string[] = [];
  const skippedRef: { survivorKey: string; field: string; okeys: string[] }[] = [];
  const groups: (AddressMergeGroup & { allowed: string[] })[] = [];
  for (const g of plan.groups) {
    const members = [g.survivorKey, ...g.loserKeys].map((k) => byKey.get(k)!);
    if (tenantFilter && !members.some((m) => (m.address.tenants ?? []).includes(tenantFilter))) continue;
    if (HISTORY_FIELDS.some((f) => new Set(members.map((m) => norm((m.address as any)[f]))).size > 1)) {
      skippedHistory.push(g.survivorKey);
      continue;
    }
    const refd = g.loserKeys.filter((k) => referenced.has(k));
    if (refd.length) {
      skippedRef.push({ survivorKey: g.survivorKey, field: [...new Set(refd.map((k) => referenced.get(k)!))].join('+'), okeys: refd });
      continue;
    }
    const survivor = byKey.get(g.survivorKey)!;
    const parsed = parseParentKey(survivor.address.parentKey!)!;
    const allowed = (parsed.parentType === 'person' ? persons : orgs).get(parsed.parentId)!;
    groups.push({ ...g, patch: restrictMergePatch(g.patch, survivor.address, allowed), allowed });
  }

  const perChannel = new Map<string, number>();
  const perTenantSet = new Map<string, number>();
  let losers = 0;
  for (const g of groups) {
    bump(perChannel, channelOf(g.identity), g.loserKeys.length);
    bump(perTenantSet, `[${g.patch.tenants.join(',')}]`);
    losers += g.loserKeys.length;
  }

  console.log(`mode: ${WRITE ? 'WRITE' : 'dry run'}${tenantFilter ? ` (tenant=${tenantFilter})` : ''}`);
  console.log(`live address rows: ${live}`);
  console.log(`excluded (tenant not on parent / parent missing): ${excluded}`);
  console.log(`without usable parentKey: ${noParentKey}`);
  console.log(`groups: ${groups.length}`);
  console.log(`losers (rows to delete): ${losers}`);
  console.log(`skippedForNotes (groups): ${plan.skippedForNotes.length}`);
  console.log(`skipped (postal history/c/o differs): ${skippedHistory.length}`);
  console.log(`skipped (loser referenced by trainer-profiles.postalAddressKey/bankAddressKey): ${skippedRef.length}`);
  for (const r of skippedRef) console.log(`  ${r.field}: survivor ${r.survivorKey}, referenced losers ${r.okeys.join(',')}`);
  console.log(`rows without collectedBy (all live): ${missingCollectedBy.length}`);
  console.log(`rows to backfill${tenantFilter ? ` (tenant=${tenantFilter})` : ''}${NO_BACKFILL ? ' [--no-backfill: none will be written]' : ''}: ${NO_BACKFILL ? 0 : backfillRows.length}`);
  console.log(`expected onAddressChange trigger runs from backfill: ${NO_BACKFILL ? 0 : backfillRows.length} (every backfilled row fires it)`);
  console.log('note: the backfill runs even if groups were skipped (independent and idempotent).');
  print('losers per channel:', perChannel);
  print('groups per resulting tenant set:', perTenantSet);

  if (resolvedOut) {
    writeFileSync(
      resolvedOut,
      JSON.stringify(
        {
          groups: groups.map((g) => ({ channel: channelOf(g.identity), survivorKey: g.survivorKey, loserKeys: g.loserKeys, tenants: g.patch.tenants })),
          skippedForNotes: plan.skippedForNotes,
          skippedHistory,
          skippedRef,
          backfillRows,
        },
        null,
        2,
      ),
    );
    console.log(`plan written to ${resolvedOut}`);
  }

  if (!WRITE) {
    console.log('dry run: nothing written. Re-run with --write to apply.');
    return;
  }

  let merged = 0;
  let skipped = 0;
  const col = db.collection('addresses');
  for (const g of groups) {
    const keys = [g.survivorKey, ...g.loserKeys];
    let ok = false;
    try {
      ok = await db.runTransaction(async (tx: any) => {
        const snaps = await Promise.all(keys.map((k) => tx.get(col.doc(k))));
        const changed = snaps.some((s: any, i: number) => !s.exists || !s.updateTime.isEqual(rowSnap.get(keys[i])!.updateTime));
        if (changed) return false;
        tx.update(col.doc(g.survivorKey), { ...g.patch });
        for (const k of g.loserKeys) tx.delete(col.doc(k));
        return true;
      });
    } catch (e) {
      console.log(`failed: survivor ${g.survivorKey}: ${(e as { code?: unknown }).code ?? 'error'}`);
    }
    if (ok) merged++;
    else {
      skipped++;
      console.log(`skipped (changed since plan): survivor ${g.survivorKey}`);
    }
  }
  console.log(`groups merged: ${merged}, skipped: ${skipped}`);

  // backfill collectedBy on live rows that still lack the field (re-read: merges may have deleted some)
  let backfilled = 0;
  const todo = NO_BACKFILL ? [] : backfillRows;
  for (let i = 0; i < todo.length; i += 400) {
    if (i > 0) await new Promise((r) => setTimeout(r, 1000));
    const chunk = todo.slice(i, i + 400);
    const snaps = await db.getAll(...chunk.map((k) => col.doc(k)));
    const batch = db.batch();
    let n = 0;
    for (const s of snaps) {
      const data = s.data();
      if (!s.exists || data?.isArchived || Array.isArray(data?.collectedBy)) continue;
      batch.update(s.ref, { collectedBy: data?.tenants ?? [] });
      n++;
    }
    if (n) await batch.commit();
    backfilled += n;
  }
  console.log(`collectedBy backfilled: ${backfilled}`);
  if (skipped > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
