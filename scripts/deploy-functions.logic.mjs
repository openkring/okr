// Pure logic for scripts/deploy-functions.mjs: which Cloud Functions changed since their last deploy.
//
// All functions ship in ONE directory, so firebase-tools' own "skip unchanged" hash (whole
// packaged source) changes for every function on every edit. Instead we hash, per exported
// function, only what that function runs:
//
//   - the source closure of the file that DEFINES it (resolved through main.ts and barrel
//     re-exports), following every import edge in the esbuild metafile — static, require and
//     dynamic import() alike — NARROWED to the files that put code into what its module loads
//     after the split (runtimeClosure). The import graph alone made 348 of 356 functions depend
//     on every model, because they import from the @okr/shared-models barrel; esbuild keeps only
//     the models a module uses. Bundled node_modules files are hashed by content;
//   - the exact version of every external package those files import;
//   - its endpoint as the functions SDK reports it (trigger, region, memory, secrets, retry …);
//   - a global part every function shares (init.ts closure, main.ts outside its export lines,
//     build options, pnpm pin, assets).
//
// Each function loads its own modules only (split-functions.mjs): code for all functions belongs in init.ts.
import { createHash } from 'node:crypto';
import ts from 'typescript';

/** Bump to force every function to count as changed once (hash recipe changed). */
export const HASH_SCHEMA = 2;

/**
 * The recipe before HASH_SCHEMA 2: the whole import closure, and split-functions*.mjs as they were then (their source
 * is part of the shared hash; 2 only added what the split returns). A record that still matches it is current, and is
 * re-recorded instead of redeployed. Remove once every function-deploy-state record has v2 hashes.
 */
export const LEGACY = {
  schema: 1,
  split: ['2b1b79b8dcb35584bbf102ecf341322e0a27de7cb5c3fe273c507894e9376cca', '1793907f0660d89a1ea597ff860fdac5d0cd66f182d0fe30b9d494b2a78e4a40'],
};

/** Record names that belong to no function: neither in the source nor live. Sorted. */
export function staleStateNames(stateNames, localNames, liveNames) {
  const keep = new Set([...localNames, ...liveNames]);
  return [...stateNames].filter((n) => !keep.has(n)).sort();
}

/**
 * The params that go into the shared hash: the non-secret ones. A function's secrets are already in its own endpoint
 * config (`secretEnvironmentVariables`), so adding a secret redeploys the functions that bind it, not every function.
 */
export const sharedParams = (params = []) => params.filter((p) => p.type !== 'secret');

/**
 * The param lists the shared hash was built from before `sharedParams` (2026-12-06): every param, or every param but one
 * secret (a secret added after the record was written). A record whose shared hash matches one of them is current, and is
 * re-recorded instead of redeployed. Remove once every function-deploy-state record carries the new shared hash.
 */
export const priorParamLists = (params = []) =>
  [params, ...params.filter((p) => p.type === 'secret').map((secret) => params.filter((p) => p !== secret))];

export const sha = (s) => createHash('sha256').update(s).digest('hex');

/** JSON.stringify with sorted object keys, so equal objects hash equally. */
export function stableStringify(v) {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

/**
 * The export table of one TS module: name → where it comes from, plus `export *` specifiers.
 *   { kind: 'local' }                         defined here (export const/function/class, export { x })
 *   { kind: 'from', spec, name }              export { name as alias } from 'spec'
 *   { kind: 'from', spec, name } via import   export const a = Ns.b  (import * as Ns from 'spec')
 *                                              export const a = b     (import { b } from 'spec')
 */
export function parseExports(text, fileName = 'x.ts') {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const namespaces = new Map(); // local ns name → spec
  const named = new Map(); // local name → { spec, name }
  const exports = new Map();
  const stars = [];
  const isExported = (n) => ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);

  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier) && st.importClause && !st.importClause.isTypeOnly) {
      const spec = st.moduleSpecifier.text;
      const nb = st.importClause.namedBindings;
      if (nb && ts.isNamespaceImport(nb)) namespaces.set(nb.name.text, spec);
      if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) named.set(el.name.text, { spec, name: (el.propertyName ?? el.name).text });
    }
  }
  for (const st of sf.statements) {
    if (ts.isExportDeclaration(st)) {
      if (st.isTypeOnly) continue;
      const spec = st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) ? st.moduleSpecifier.text : null;
      if (!st.exportClause) { if (spec) stars.push(spec); continue; }
      if (ts.isNamedExports(st.exportClause)) {
        for (const el of st.exportClause.elements) {
          if (el.isTypeOnly) continue;
          const local = (el.propertyName ?? el.name).text;
          if (spec) exports.set(el.name.text, { kind: 'from', spec, name: local });
          else if (named.has(local)) exports.set(el.name.text, { kind: 'from', ...named.get(local) });
          else exports.set(el.name.text, { kind: 'local' });
        }
      }
      continue;
    }
    if (!isExported(st)) continue;
    if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name)) continue;
        const init = d.initializer;
        if (init && ts.isPropertyAccessExpression(init) && ts.isIdentifier(init.expression) && namespaces.has(init.expression.text)) {
          exports.set(d.name.text, { kind: 'from', spec: namespaces.get(init.expression.text), name: init.name.text });
        } else if (init && ts.isIdentifier(init) && named.has(init.text)) {
          exports.set(d.name.text, { kind: 'from', ...named.get(init.text) });
        } else {
          exports.set(d.name.text, { kind: 'local' });
        }
      }
    } else if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) {
      exports.set(st.name.text, { kind: 'local' });
    }
  }
  return { exports, stars };
}

/** Resolve a relative specifier against the files the bundle actually contains. */
export function resolveSpecifier(fromFile, spec, has) {
  if (!spec.startsWith('.')) return null;
  const parts = fromFile.split('/').slice(0, -1);
  for (const seg of spec.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.') parts.push(seg);
  }
  const base = parts.join('/');
  return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}.js`, `${base}/index.js`].find(has) ?? null;
}

/**
 * The file that defines export `name` of `file`, following re-exports and namespace aliases.
 * Returns null when it cannot be followed (non-relative specifier, missing file, cycle).
 */
export function resolveDefinition(name, file, { readFile, has }, seen = new Set()) {
  const key = `${file}#${name}`;
  if (seen.has(key)) return null;
  seen.add(key);
  const { exports, stars } = parseExports(readFile(file), file);
  const e = exports.get(name);
  if (e?.kind === 'local') return file;
  if (e?.kind === 'from') {
    const target = resolveSpecifier(file, e.spec, has);
    return target ? resolveDefinition(e.name, target, { readFile, has }, seen) : null;
  }
  for (const spec of stars) {
    const target = resolveSpecifier(file, spec, has);
    const hit = target && resolveDefinition(name, target, { readFile, has }, seen);
    if (hit) return hit;
  }
  return null;
}

/**
 * Content hash of one bundled file as it RUNS: a file that contributes no bytes to the bundle
 * (interfaces, types, fully tree-shaken) hashes to a constant, and TS sources are hashed after
 * type-stripping (`transform`, e.g. esbuild transformSync with minifyWhitespace), so type-only,
 * comment-only and formatting edits deploy nothing. node_modules files hash raw.
 */
export function runtimeHash({ path, text, bytesInOutput, transform }) {
  if (path.includes('node_modules/')) return sha(text);
  if (!bytesInOutput) return 'no-runtime-code';
  return sha(transform(text, path));
}

/** Package name of a bare import path: 'firebase-admin/firestore' → 'firebase-admin', '@a/b/c' → '@a/b'. */
export const packageName = (p) => (p.startsWith('@') ? p.split('/').slice(0, 2) : p.split('/').slice(0, 1)).join('/');

const NM = 'node_modules/';

/** Package of a metafile input path under node_modules/ (last segment wins); null otherwise. */
export function bundledPackage(path) {
  const i = path.lastIndexOf(NM);
  if (i < 0) return null;
  const name = packageName(path.slice(i + NM.length));
  if (!name) return null;
  return { name, dir: path.slice(0, i + NM.length) + name };
}

/** Deduplicated (name+version), name-then-version-sorted {name, version} of externals and bundled node_modules packages; no @okr/*, no 'missing'. */
export function functionPackages({ files, externals, versionOf, bundledVersionOf }) {
  const seen = new Map();
  const add = (name, version) => {
    if (name.startsWith('@okr/') || version === 'missing') return;
    seen.set(`${name}\0${version}`, { name, version });
  };
  for (const name of externals) add(name, versionOf(name));
  const dirs = new Set();
  for (const f of files) {
    const b = bundledPackage(f);
    if (!b || dirs.has(b.dir)) continue;
    dirs.add(b.dir);
    add(b.name, bundledVersionOf(b.dir));
  }
  const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  return [...seen.values()].sort((a, b) => cmp(a.name, b.name) || cmp(a.version, b.version));
}

/** Firestore REST value: strings, booleans, arrays, plain objects (others stringified). */
export function toFirestoreValue(v) {
  if (typeof v === 'boolean') return { booleanValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFirestoreValue) } };
  if (v && typeof v === 'object') return { mapValue: { fields: toFirestoreFields(v) } };
  return { stringValue: String(v) };
}

/** Firestore REST fields of an object; undefined fields dropped. */
export function toFirestoreFields(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined).map(([k, v]) => [k, toFirestoreValue(v)]));
}

/** PATCH body that writes only the keys of `rec` that are set. */
export function stateWrite(docPath, rec) {
  return { update: { name: docPath, fields: toFirestoreFields(rec) },
    updateMask: { fieldPaths: Object.keys(rec).filter((k) => rec[k] !== undefined) } };
}

/**
 * Transitive closure over the esbuild metafile `inputs` from `roots`, following every import kind
 * (import-statement, require-call, dynamic-import …). Returns the bundled files and the external
 * packages they import.
 */
export function closure(inputs, roots) {
  const files = new Set();
  const externals = new Set();
  const queue = [...roots];
  while (queue.length) {
    const f = queue.pop();
    if (files.has(f) || !inputs[f]) continue;
    files.add(f);
    for (const imp of inputs[f].imports ?? []) {
      if (imp.external) externals.add(packageName(imp.path));
      else if (!files.has(imp.path)) queue.push(imp.path);
    }
  }
  return { files, externals };
}

/**
 * Files that put code into what a split entry loads: its own output and every chunk that output imports, statically or
 * dynamically, transitively. outputs: metafile.outputs of the split build. null when no output has that entry point.
 */
export function loadedFiles(outputs, entryPoint) {
  const start = Object.keys(outputs).find((o) => outputs[o].entryPoint === entryPoint);
  if (!start) return null;
  const files = new Set();
  const seen = new Set();
  const queue = [start];
  while (queue.length) {
    const o = queue.pop();
    if (seen.has(o) || !outputs[o]) continue;
    seen.add(o);
    for (const [f, i] of Object.entries(outputs[o].inputs ?? {})) if (i.bytesInOutput) files.add(f);
    for (const imp of outputs[o].imports ?? []) if (!imp.external) queue.push(imp.path);
  }
  return files;
}

/**
 * What a function runs: the files of its import closure (`importFiles`, from the one-bundle metafile `inputs`) that put
 * code into what its module loads (`loaded`, see loadedFiles), and the external packages those files import.
 * Code of a file that esbuild left out cannot run, so leaving the file out of the hash cannot miss a change.
 */
export function runtimeClosure(inputs, importFiles, loaded) {
  const files = new Set([...importFiles].filter((f) => loaded.has(f)));
  const externals = new Set();
  for (const f of files) for (const imp of inputs[f]?.imports ?? []) if (imp.external) externals.add(packageName(imp.path));
  return { files, externals };
}

/** main.ts without its import and export statements: the code that runs once for every function. */
export function mainSkeleton(text) {
  const sf = ts.createSourceFile('main.ts', text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  return sf.statements
    .filter((st) => !ts.isImportDeclaration(st) && !ts.isExportDeclaration(st)
      && !ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
    .map((st) => st.getText(sf))
    .join('\n');
}

/**
 * The bundle files every function shares: the closures of main.ts imports that define no
 * function (init.ts, express, …). `functionModules` are the main.ts specifiers the exports
 * resolve through.
 */
export function globalRoots(inputs, mainFile, functionModules) {
  return (inputs[mainFile]?.imports ?? [])
    .filter((i) => !i.external && !functionModules.has(i.path))
    .map((i) => i.path);
}

/**
 * One hash per function plus its parts, so a plan can say WHY it changed.
 * fileHash(path) → content hash, versionOf(pkg) → installed version.
 */
export function functionHash({ files, externals, endpoint, globalHash, fileHash, versionOf, schema = HASH_SCHEMA }) {
  const src = sha(stableStringify({
    files: [...files].sort().map((f) => [f, fileHash(f)]),
    externals: [...externals].sort().map((p) => [p, versionOf(p)]),
  }));
  const config = sha(stableStringify(endpoint ?? null));
  const hash = sha(stableStringify({ v: schema, src, config, global: globalHash })).slice(0, 40);
  return { hash, src, config, global: globalHash };
}

/** Secret versions a live function pins: { NAME: '3' }. */
export function pinnedSecrets(liveFn) {
  return Object.fromEntries((liveFn?.serviceConfig?.secretEnvironmentVariables ?? []).map((s) => [s.secret, String(s.version)]));
}

/**
 * Decide per function: deploy (with reasons) or skip.
 *   local:   { name: { hash, src, config, global } }
 *   live:    { name: GCF v2 function (state, updateTime, labels, serviceConfig) }
 *   state:   { name: { hash, src, config, global, fbHash } }  — recorded at our last deploy
 *   latestSecrets: { SECRET: '4' } latest enabled version per secret (optional)
 *   forced:  names to deploy regardless; all: deploy everything
 *   legacy:  { name: { hash } } under the LEGACY recipe; a record that matches it is current → `migrate` (re-record)
 *   priorGlobals: shared hashes of the recipe before `sharedParams`; same code + config + one of them → `migrate`
 */
export function planDeploy({ local, live, state, latestSecrets = {}, forced = [], all = false, legacy = {}, priorGlobals = new Set() }) {
  const deploy = [];
  const skip = [];
  const migrate = [];
  for (const name of Object.keys(local).sort()) {
    const want = local[name];
    const have = live[name];
    const rec = state[name];
    const reasons = [];
    if (all) reasons.push('--all');
    if (forced.includes(name)) reasons.push('named');
    if (!have) reasons.push('new');
    else {
      if (have.state !== 'ACTIVE') reasons.push(`live state ${have.state}`);
      if (!rec) reasons.push('no deploy record');
      else {
        if (rec.fbHash !== have.labels?.['firebase-functions-hash']) reasons.push('deployed outside this script since');
        if (legacy[name] && rec.hash === legacy[name].hash && rec.hash !== want.hash) migrate.push(name);
        else if (rec.global !== want.global && priorGlobals.has(rec.global) && rec.src === want.src && rec.config === want.config) migrate.push(name);
        else {
          if (rec.src !== want.src) reasons.push('code');
          if (rec.config !== want.config) reasons.push('config');
          if (rec.global !== want.global) reasons.push('shared setup');
          if (rec.hash !== want.hash && reasons.length === 0) reasons.push('hash schema');
        }
      }
      for (const [secret, version] of Object.entries(pinnedSecrets(have))) {
        const latest = latestSecrets[secret];
        if (latest && /^\d+$/.test(version) && Number(latest) > Number(version)) reasons.push(`secret ${secret} v${version}→v${latest}`);
      }
    }
    (reasons.length ? deploy : skip).push({ name, reasons });
  }
  const orphans = Object.keys(live).filter((n) => !local[n]).sort();
  const skipped = new Set(skip.map((s) => s.name));
  return { deploy, skip, orphans, migrate: migrate.filter((n) => skipped.has(n)) };
}

/**
 * Functions a deploy ships only when they are named, live or not. beforeSignIn is asked at every sign-in of every app: a
 * broken one locks everybody out. Every deploy registers it with Firebase Auth, so an ordinary one would switch it on again
 * after somebody switched it off in an emergency.
 */
export const HELD_BACK = ['beforeSignIn'];

export const isHeldBack = (name, forced) => HELD_BACK.includes(name) && !forced.includes(name);
const isBlocking = (name, liveFn) => HELD_BACK.includes(name) || !!liveFn?.labels?.['deployment-blocking'];
const namedDeploy = (names) => `FUNCTIONS_FORCE=1 pnpm run deploy:functions ${names.join(' ')}`;

/**
 * The plan without the held back functions: they are in none of its lists, so nothing is deployed, adopted or recorded for them.
 * `heldBack`: those with something to deploy, { name, isLive, reasons }.
 * `gone`: blocking functions that are live but no longer in the source. Firebase Auth may still call them, so the run must stop.
 */
export function withoutHeldBack(plan, live, forced = []) {
  const runs = (name) => !isHeldBack(name, forced);
  return {
    ...plan,
    deploy: plan.deploy.filter((d) => runs(d.name)),
    skip: plan.skip.filter((d) => runs(d.name)),
    migrate: plan.migrate.filter(runs),
    heldBack: plan.deploy.filter((d) => !runs(d.name))
      .map(({ name, reasons }) => ({ name, isLive: !!live[name], reasons: reasons.filter((r) => r !== '--all') }))
      .filter((d) => d.reasons.length),
    gone: plan.orphans.filter((name) => isBlocking(name, live[name])),
  };
}

/** One line about the held back functions, '' when there is nothing to say. */
export function heldBackLine({ heldBack }) {
  if (!heldBack.length) return '';
  const what = heldBack.map(({ name, isLive, reasons }) => `${name} (${isLive ? `live, a changed version waits (${reasons.join(', ')})` : 'never deployed'})`);
  return `Held back, deployed only when named: ${what.join(', ')} — ${namedDeploy(heldBack.map((d) => d.name))}`;
}

// ---- blocking functions: registered with Firebase Auth? -------------------------------------------------------------
// firebase-tools first creates or updates the function, then writes its address into the Identity Platform config
// (`blockingFunctions.triggers.<key>.functionUri`). When the second step fails the function is ACTIVE, but nobody asks it.

/** The key of an endpoint's blocking trigger in that config (`beforeSignIn`), null for any other function. */
export const authTriggerKey = (endpoint) => endpoint?.blockingTrigger?.eventType.split('.').pop() ?? null;

/** 'on', 'off', 'other' (another address is registered) or 'unknown' (config null: it could not be read). */
export function registrationOf(config, key, liveFn) {
  if (!config) return 'unknown';
  const uri = config.blockingFunctions?.triggers?.[key]?.functionUri;
  if (!uri) return 'off';
  return [liveFn?.serviceConfig?.uri, liveFn?.url].includes(uri) ? 'on' : 'other';
}

const REGISTRATION = {
  on: 'it is registered with Firebase Auth, but the deploy reported an error or its revision is not new',
  off: 'it is not registered with Firebase Auth, which does not ask it',
  other: 'Firebase Auth has another address registered',
  unknown: 'its registration with Firebase Auth could not be read',
};

/** Whether a function counts as deployed. A blocking one also needs a deploy call without an error and its registration. */
export const confirmed = ({ liveFn, startIso, blocking, threw, registration }) =>
  deployedSince(liveFn, startIso) && (!blocking || (!threw && registration === 'on'));

/** Batches with every blocking function on its own, at the end: an error of another function must not count as its own. */
export const deployGroups = (names, size, blocks) =>
  [...batches(names.filter((n) => !blocks(n)), size), ...names.filter(blocks).map((n) => [n])];

/** What to say before a blocking function is deployed, '' when there is nothing to say. */
export function switchOnNotice(name, liveFn, registration) {
  if (registration === 'unknown') return `${name}: ${REGISTRATION.unknown}. The deploy would not count as done; if somebody switched it off, the deploy switches it on again.`;
  if (!liveFn || registration === 'on') return '';
  return `${name}: live, but ${REGISTRATION[registration]}. Somebody may have switched it off on purpose: this deploy switches it on again.`;
}

/** The lines about what failed. `registrations`: { name: registration } of the blocking functions. */
export function failureHints(failed, blocks, registrations) {
  const others = failed.filter((n) => !blocks(n));
  const lines = [];
  if (others.length) {
    lines.push(`✖ Still serving the previous revision: ${others.join(' ')}`,
      '  Re-run `pnpm run deploy:functions` later — it picks up exactly these again (429 / europe-west6 CPU quota clear over time).');
  }
  for (const name of failed.filter(blocks)) {
    lines.push(`✖ ${name}: not confirmed as deployed; ${REGISTRATION[registrations[name] ?? 'unknown']}. Nothing was recorded. Check:`,
      '    - Is Identity Platform enabled for the project? Blocking functions need it (Firebase console › Authentication › Settings).',
      '    - Is the function registered there under «Blocking functions»?',
      '    - Can you still sign in to an app with email and password? If not, set the blocking function to «None» there at once.',
      `  An ordinary re-run leaves it out. Run: ${namedDeploy([name])}`);
  }
  return lines;
}

/**
 * Bootstrap: a function with no usable record counts as current when its live revision is newer
 * than the last commit to anything it is built from and none of those files is uncommitted.
 *   lastChange(file) → ISO time or null; dirty: Set of uncommitted files.
 */
export function adoptable({ updateTime, files, lastChange, dirty }) {
  if (!updateTime) return false;
  let newest = 0;
  for (const f of files) {
    if (dirty.has(f)) return false;
    const t = lastChange(f);
    if (t) newest = Math.max(newest, new Date(t).getTime());
  }
  return new Date(updateTime).getTime() > newest;
}

// ---- stops before anything is deployed -------------------------------------------------------------------------------

/**
 * The live code this deploy would take back: functions to deploy whose recorded commit has commits that HEAD lacks.
 *   missing(commit) → the commits (one line each) that touch function sources and are not in HEAD; null: commit unknown here.
 * → [{ commit, names, commits }], the most functions first. Empty: HEAD holds everything that is live.
 */
export function olderThanLive({ deploy, state, missing }) {
  const byCommit = new Map();
  for (const { name } of deploy) {
    const commit = state[name]?.commit;
    if (commit) byCommit.set(commit, [...(byCommit.get(commit) ?? []), name]);
  }
  return [...byCommit]
    .map(([commit, names]) => ({ commit, names, commits: missing(commit) }))
    .filter(({ commits }) => commits === null || commits.length)
    .sort((a, b) => b.names.length - a.names.length);
}

/** What to say about them. */
export function olderThanLiveText(older, head) {
  const short = (list, n) => `${list.slice(0, n).join(', ')}${list.length > n ? ` and ${list.length - n} more` : ''}`;
  return [
    `This checkout (${head.slice(0, 9)}) is older than what is live, or on another branch. The deploy would take live code back:`,
    ...older.flatMap(({ commit, names, commits }) => [
      `  ${names.length} function(s) run ${commit.slice(0, 9)}: ${short(names, 5)}`,
      ...(commits === null
        ? ['    This commit is unknown here: run `git fetch`, or it was never pushed.']
        : [...commits.slice(0, 5).map((c) => `    not in this checkout: ${c}`), ...(commits.length > 5 ? [`    … and ${commits.length - 5} more`] : [])]),
    ]),
    '  Update the checkout (git pull) and run this again. Only to go back on purpose: --allow-older.',
  ].join('\n');
}

/**
 * The secrets a deploy needs: { NAME: [function that binds it, …] }. Every one of the source, not only those of the functions
 * to deploy: firebase-tools asks for each secret param without a value in every call, whatever --only names.
 */
export function neededSecrets({ params = [], endpoints }) {
  const out = Object.fromEntries(params.filter((p) => p.type === 'secret').map((p) => [p.name, []]));
  for (const name of Object.keys(endpoints)) for (const { key, secret } of endpoints[name]?.secretEnvironmentVariables ?? []) (out[secret ?? key] ??= []).push(name);
  return out;
}

/** Whether a firebase call ended because somebody stopped it (Ctrl+C, kill): then the run stops too, instead of going on with the next batch. */
export const interrupted = (e) => ['SIGINT', 'SIGTERM'].includes(e?.signal) || [130, 143].includes(e?.status);

/** Split names into batches of `size`. */
export const batches = (names, size) => Array.from({ length: Math.ceil(names.length / size) }, (_, i) => names.slice(i * size, (i + 1) * size));

/** A deploy succeeded for a function when its live revision is newer than the batch start and ACTIVE. */
export const deployedSince = (liveFn, startIso) => !!liveFn && liveFn.state === 'ACTIVE' && new Date(liveFn.updateTime) > new Date(startIso);

// ---- security values in the functions' .env (spec 1.228, Plan E) --------------------------------------------------
// Three plain values of the security event detection. They are no secrets, but the repository is public, so they live in the
// git-ignored apps/functions/.env.security (scripts/security-audit-setup.sh values). Not in apps/functions/.env: Nx would load
// that into the unit tests. firebase-tools reads `.env` from the deployed directory.
const ACCOUNT = /^[^@\s,]+@[^@\s,]+$/;
const SECURITY_ENV = {
  // optional: empty means every Firestore export raises W6, which is wanted while no scheduled export job runs.
  // The managed backup schedule makes backups, not exports, so it never raises W6.
  SECURITY_TRUSTED_EXPORTERS: { valid: (v) => v.split(',').every((a) => ACCOUNT.test(a)) },
  SECURITY_CANARY_BUCKET: {
    valid: (v) => /^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/.test(v),
    missing: 'a read of the canary bucket never raises an alarm (W9)',
  },
  SECURITY_RUNTIME_SA: { valid: (v) => ACCOUNT.test(v) }, // optional: the functions ask the metadata server
};

/**
 * The file with the values: this checkout, else the main one (a worktree does not have the git-ignored file). `file` is also
 * where a new one belongs: the main checkout survives the worktree. `note` names the path, never a value.
 */
export function findSecurityEnv(repoRoot, gitCommonDir, exists) {
  const paths = [...new Set([repoRoot, gitCommonDir.replace(/\/\.git\/?$/, '')].map((root) => `${root}/apps/functions/.env.security`))];
  const file = paths.find(exists);
  return file ? { file, found: true, note: `Security values from ${file}` } : { file: paths.at(-1), found: false, note: `The file with the security values does not exist: ${paths.join(' or ')}` };
}

/** The known values of the file's text (null = no file), the `.env` to deploy, and a warning per missing or unusable value. */
export function securityEnv(text) {
  const raw = {};
  for (const line of (text ?? '').split(/\r?\n/)) {
    const m = /^\s*([A-Z_]+)\s*=(.*)$/.exec(line);
    if (m && m[1] in SECURITY_ENV) raw[m[1]] = m[2].replace(/["'\s]/g, '');
  }
  const values = {};
  const warnings = [];
  for (const [key, { valid, missing }] of Object.entries(SECURITY_ENV)) {
    if (raw[key] && valid(raw[key])) values[key] = raw[key];
    else if (raw[key]) warnings.push(`${key} has no valid value${missing ? `: ${missing}` : ''}.`);
    else if (missing) warnings.push(`${key} is missing: ${missing}.`);
  }
  return { values, file: Object.entries(values).map(([k, v]) => `${k}=${v}\n`).join(''), warnings };
}

/** Names of the values a live function (GCF v2) has and this deploy would take away. Never a value. */
export const lostSecurityValues = (liveFns, values) =>
  Object.keys(SECURITY_ENV).filter((k) => !values[k] && liveFns.some((f) => f?.serviceConfig?.environmentVariables?.[k]));

/** Whether one of the files reads such a value. */
export const usesSecurityEnv = (texts) => texts.some((t) => Object.keys(SECURITY_ENV).some((k) => t.includes(`process.env['${k}']`)));

/** The endpoint for the config hash: a changed value redeploys the functions that read it, and only those. */
export const withSecurityEnv = (endpoint, values, uses) => (uses && Object.keys(values).length ? { ...endpoint, securityEnv: values } : endpoint);
