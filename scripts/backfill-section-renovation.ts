/**
 * ONE-TIME DATA FIX — brings every stored section up to date with the renovated section types, in clearly separated steps.
 * One run applies all steps to a document and writes it once.
 *
 * STEP image-styles (ready) — removes the image-style fields retired on 2026-11-27 from every stored `imageStyle`:
 *   `sizes`, `fill`, `hasPriority`, `zoomFactor`, `showTitle`, `showSource` (REMOVED_IMAGE_STYLE_FIELDS). The app no longer
 *   reads them; left in Firestore they only mislead whoever investigates later. Any object under a key `imageStyle` is
 *   cleaned, at any depth: section properties, article and mail blocks, the blocks of columns.
 *   HEIGHT: `fill` is merged into `height`. A fixed height WITHOUT `fill: true` showed the whole image, letterboxed; it loses
 *   the height and keeps showing the whole image. Thumbnails keep their height, and so do hero sections (their logo is
 *   letterboxed by code). The dry run lists every such document: those are the ones whose look would otherwise change.
 *
 * STEP emergency-button (ready) — a button section stored before `ButtonAction.Emergency` existed is recognised only by its
 *   name `emergency-button`; readers draw it as the emergency button through `withLegacyEmergency`. The step stores exactly
 *   what that function shows (`emergencyButtonConfig` + `content.position = Top`), so the look does not change and the
 *   name no longer carries the meaning.
 *
 * STEP article-classic (only with --article-cleanup) — step 4 of the article migration (spec 1.173 §11): an article with blocks
 *   loses the fields its blocks replaced (`properties.images`, `imageStyle`, `imageLayout`, `slideshow`, `cta`, `contentI18n`);
 *   its `content` becomes the empty default. Readers take all of these from the blocks, so no page changes by it. Only the
 *   pages' `sections` (not Versand drafts), no travel-journal articles. Afterwards `migrate-article-blocks --undo` cannot
 *   bring an article back; the backup can. The flag also cleans the blocks (see --with-article-blocks).
 *
 * NOT YET: PeopleSection and HeroSection renovations have no «old → new» field mapping yet; they join as steps once they do.
 *
 * WHERE: every collection named `sections` (the pages' `sections` and the Versand drafts' `mailPages/{key}/sections`) and
 * `notices`.
 *
 * ARTICLES WITH BLOCKS (1.173), without --article-cleanup: their classic `properties.imageStyle` (and every other classic field) is NEVER touched — it
 * stays byte-identical until the 1.173 clean-up of old fields (not before 2026-12-22, owner's go-ahead). Their blocks are
 * cleaned only with `--with-article-blocks`: a changed blocks list makes `migrate-article-blocks --undo` skip that article
 * (edited since). Without the flag such articles are left out entirely and counted.
 *
 * RELEASE ORDER: run `--apply` only after the app release that stops reading the old fields is live.
 *
 * SAFETY: dry run by default. `--apply` needs `--backup=<file>` OUTSIDE the repository: every document that will be written
 * is saved there first, as it is now (Timestamps become {_seconds, _nanoseconds}). Each document is written in a transaction
 * that re-reads it and runs the steps again, so a concurrent edit is never overwritten; only the top-level fields that
 * changed are written. 5 writes per second. A second run finds nothing left to do.
 *
 * Usage (bundled first: the repo runs .ts scripts as ESM, where extension-less imports fail):
 *   pnpm exec esbuild scripts/backfill-section-renovation.ts --bundle --platform=node --packages=external \
 *     --tsconfig=tsconfig.base.json --format=cjs --outfile=dist/scripts/backfill-section-renovation.cjs
 *   node dist/scripts/backfill-section-renovation.cjs                                    # dry run
 *   node dist/scripts/backfill-section-renovation.cjs --apply --backup=/tmp/section-backup.json
 *   node dist/scripts/backfill-section-renovation.cjs --with-article-blocks [--apply --backup=<file>]   # owner's decision
 *   node dist/scripts/backfill-section-renovation.cjs --article-cleanup [--apply --backup=<file>]       # 1.173 step 4, owner's go-ahead
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type DocumentReference, type DocumentSnapshot, type Firestore } from 'firebase-admin/firestore';
import { cleanStoredImageStyles, hasArticleBlocks, stripClassicArticleFields, withClassicFields, type ButtonSection, type SectionModel } from '@okr/shared-models';
// the file, not the lib index: the index also pulls in Angular-only code
import { withLegacyEmergency } from '../libs/cms/section/util/src/lib/button-presets.util';

const PROJECT_ID = 'bkaiser-org';
const PAUSE_MS = 200; // 5 writes per second

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const backupArg = args.find((arg) => arg.startsWith('--backup='))?.slice('--backup='.length);
const articleCleanup = args.includes('--article-cleanup');
const withArticleBlocks = articleCleanup || args.includes('--with-article-blocks');
const KNOWN_ARGS = ['--apply', '--with-article-blocks', '--article-cleanup'];
const unknown = args.filter((arg) => !KNOWN_ARGS.includes(arg) && !arg.startsWith('--backup='));
if (unknown.length > 0) throw new Error(`unknown argument(s): ${unknown.join(' ')}`);

type Data = Record<string, unknown>;

/** what one step did to one document; `value` is the input itself when it did nothing */
interface StepResult { value: Data; changed: boolean; looksDifferent?: string; counts?: Record<string, number> }

/** `path` is the document path, e.g. 'sections/abc' or 'mailPages/x/sections/abc' */
interface Step { name: string; run(data: Data, path: string): StepResult }

// ------------------------------------------------------ steps ------------------------------------------------------

const imageStyles: Step = {
  name: 'image-styles',
  run(data) {
    // a hero keeps its height (its logo is drawn letterboxed by code); a block article keeps its classic style (1.173)
    const r = cleanStoredImageStyles(data, { keepHeight: data['type'] === 'hero', keepClassicStyle: true });
    if (r.styles === 0) return { value: data, changed: false };
    return {
      value: r.value as Data,
      changed: true,
      looksDifferent: r.heightReset > 0 ? `height → whole image, ${r.heightReset} style(s)` : undefined,
      counts: { styles: r.styles, ...Object.fromEntries(Object.entries(r.removed).map(([field, n]) => [`removed.${field}`, n])) },
    };
  },
};

const emergencyButton: Step = {
  name: 'emergency-button',
  run(data) {
    if (data['type'] !== 'button') return { value: data, changed: false };
    const patched = withLegacyEmergency(data as unknown as ButtonSection) as unknown as Data;
    if (patched === data) return { value: data, changed: false };
    return { value: patched, changed: true, counts: { buttons: 1 } };
  },
};

/** only the pages' own `sections` collection; a Versand draft's sections are not articles of a page */
const isPageSection = (path: string): boolean => path.split('/').length === 2 && path.startsWith('sections/');

/** articles the clean-up would change for a reader (never expected): left as they are */
const heldBack: string[] = [];

const articleClassic: Step = {
  name: 'article-classic',
  run(data, path) {
    if (!isPageSection(path)) return { value: data, changed: false };
    const r = stripClassicArticleFields(data);
    if (r.removed.length === 0) return { value: data, changed: false };
    // what every reader sees must not change; otherwise the article is held back and listed
    const seen = (d: Data): string => JSON.stringify(withClassicFields(d as unknown as SectionModel));
    if (seen(data) !== seen(r.value as Data)) {
      heldBack.push(path);
      return { value: data, changed: false };
    }
    return { value: r.value as Data, changed: true, counts: Object.fromEntries(r.removed.map((field) => [field, 1])) };
  },
};

// the classic fields go first: the image-style step then has only the blocks left to clean
const STEPS: Step[] = [...(articleCleanup ? [articleClassic] : []), imageStyles, emergencyButton];

// ------------------------------------------------------ runner ------------------------------------------------------

/** without --with-article-blocks an article with blocks is not written at all (1.173 undo) */
const isLeftOut = (data: Data): boolean => !withArticleBlocks && hasArticleBlocks(data);

interface Outcome { value: Data; steps: StepResult[]; byStep: string[] }

function runSteps(data: Data, path: string): Outcome {
  let value = data;
  const steps: StepResult[] = [];
  const byStep: string[] = [];
  for (const step of STEPS) {
    const r = step.run(value, path);
    if (!r.changed) continue;
    value = r.value;
    steps.push(r);
    byStep.push(step.name);
  }
  return { value, steps, byStep };
}

/** the top-level fields whose value the steps changed */
function changedFields(before: Data, after: Data): Data {
  return Object.fromEntries(Object.keys(after).filter((key) => after[key] !== before[key]).map((key) => [key, after[key]]));
}

function assertOutsideRepo(file: string): string {
  const path = resolve(file);
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  if (path === root || path.startsWith(root + '/')) throw new Error(`--backup must be outside the repository: ${path}`);
  if (existsSync(path)) throw new Error(`--backup exists already, choose a new file: ${path}`);
  return path;
}

interface Planned { ref: DocumentReference; path: string; before: Data }

const label = (snap: DocumentSnapshot, data: Data): string =>
  `${snap.ref.path} (${String(data['type'] ?? snap.ref.parent.id)}, «${String(data['name'] ?? data['title'] ?? '')}»)`;

const bump = (map: Record<string, number>, key: string, n = 1): void => { map[key] = (map[key] ?? 0) + n; };

async function scan(db: Firestore): Promise<Planned[]> {
  const snaps: DocumentSnapshot[] = [
    ...(await db.collectionGroup('sections').get()).docs,
    ...(await db.collection('notices').get()).docs,
  ];
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} — ${snaps.length} documents scanned, steps: ${STEPS.map((s) => s.name).join(', ')}\n`);

  const planned: Planned[] = [];
  const byType: Record<string, number> = {};
  const leftOutByType: Record<string, number> = {};
  const counts: Record<string, Record<string, number>> = {};
  const looks: string[] = [];
  const leftOutLooks: string[] = [];
  const buttons: string[] = [];
  for (const snap of snaps) {
    const data = snap.data() ?? {};
    const outcome = runSteps(data, snap.ref.path);
    if (outcome.steps.length === 0) continue;
    const type = String(data['type'] ?? snap.ref.parent.id);
    const look = outcome.steps.map((s) => s.looksDifferent).filter(Boolean).join('; ');
    if (isLeftOut(data)) {
      bump(leftOutByType, type);
      if (look) leftOutLooks.push(`${label(snap, data)}: ${look}`);
      continue;
    }
    planned.push({ ref: snap.ref, path: snap.ref.path, before: data });
    bump(byType, type);
    outcome.steps.forEach((r, i) => {
      const step = outcome.byStep[i];
      counts[step] ??= {};
      bump(counts[step], 'documents');
      for (const [key, n] of Object.entries(r.counts ?? {})) bump(counts[step], key, n);
    });
    if (look) looks.push(`${label(snap, data)}: ${look}`);
    if (outcome.byStep.includes('emergency-button')) buttons.push(label(snap, data));
  }

  console.log(`${planned.length} documents to write`);
  console.log('by section type:', Object.fromEntries(Object.entries(byType).sort((a, b) => b[1] - a[1])));
  for (const [step, c] of Object.entries(counts)) console.log(`step ${step}:`, c);
  if (articleCleanup) {
    console.log(`\narticle-classic held back, readers would see a change (${heldBack.length}):`);
    for (const line of heldBack) console.log(`  ${line}`);
  }
  console.log(`\nemergency buttons patched (look unchanged) (${buttons.length}):`);
  for (const line of buttons) console.log(`  ${line}`);
  console.log(`\nlook changes (${looks.length}):`);
  for (const line of looks) console.log(`  ${line}`);
  const leftOut = Object.values(leftOutByType).reduce((a, b) => a + b, 0);
  if (leftOut > 0) {
    console.log(`\n${leftOut} articles with blocks left out (1.173; see --with-article-blocks):`, leftOutByType);
    console.log(`  of these, look would change once their blocks are cleaned (${leftOutLooks.length}):`);
    for (const line of leftOutLooks) console.log(`    ${line}`);
  }
  return planned;
}

async function main(): Promise<void> {
  const backup = apply ? assertOutsideRepo(backupArg ?? (() => { throw new Error('--apply needs --backup=<file>'); })()) : undefined;
  if (!getApps().length) initializeApp({ projectId: PROJECT_ID });
  const db = getFirestore();

  const planned = await scan(db);
  if (!apply || planned.length === 0) {
    if (!apply) console.log('\nDry run only. Re-run with --apply --backup=<file> to write.');
    return;
  }

  writeFileSync(backup as string, JSON.stringify(planned.map(({ path, before }) => ({ path, data: before })), null, 2), { mode: 0o600, flag: 'wx' });
  console.log(`\nbackup written: ${backup}\n`);

  let written = 0;
  for (const { ref, path } of planned) {
    const done = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.data();
      if (!data || isLeftOut(data)) return false;
      const outcome = runSteps(data, ref.path);
      if (outcome.steps.length === 0) return false;
      tx.update(ref, changedFields(data, outcome.value));
      return true;
    });
    if (done) written++;
    console.log(`  ${done ? 'written' : 'skipped'} ${path}`);
    await sleep(PAUSE_MS);
  }
  console.log(`\n${written} of ${planned.length} documents written.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
