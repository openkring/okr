#!/usr/bin/env node
// Deploy Cloud Functions through the Cloud Build buildpack — only those whose code changed since
// their last deploy — with a pnpm-pin safety canary and a per-function result.
//
// WHAT IS DEPLOYED. All functions ship in one directory, so firebase-tools' own skip hash
// changes for every function on every edit. scripts/deploy-functions.logic.mjs hashes each
// function's own closure instead (defining file + everything it imports, static or dynamic;
// external package versions; its endpoint config; the shared init/build setup). A function is
// deployed when that hash differs from the one recorded at its last deploy (Firestore
// `function-deploy-state/{name}`), when it is new, not ACTIVE, has no record, was deployed by
// something else since (firebase's own hash label moved), or pins an older version of a secret
// than the latest. Live functions missing from the source are listed, never deleted.
//
// LOADING. After the build, scripts/split-functions.mjs replaces the one bundle by one file per function module, so an
// instance loads only what its function needs (115 instead of 220 MB). It compares the endpoints with those of the one
// bundle, loads every module on its own, and stops the deploy when anything differs. A function's hash covers the files
// of its import closure (metafile of the one bundle) that put code into what its split module loads (metafile of the
// split): a model edit redeploys the functions that use the model, not every function importing @okr/shared-models.
//
// HOW. Batches (default 20) with a pause in between; after each batch the live functions are read
// back and only those with a fresh ACTIVE revision count as deployed (the CLI exits 0 even when
// single functions fail on the 429 mutation quota or the europe-west6 CPU quota). Failed names are
// retried in small batches. The run ends with a per-function list and exits 1 if any failed.
//
// PNPM PIN. The buildpack installs prod deps with the pnpm version pinned in the deployed
// package.json. That pin is DECOUPLED from your local dev pnpm (root packageManager): it defaults
// to the last version that deployed successfully (scripts/functions-pnpm-verified.json),
// overridable with FUNCTIONS_PNPM. To move to a new pnpm version, set FUNCTIONS_PNPM=<v>; the
// script deploys ONE trivial function (canary) first, then records it as verified.
// Why decoupled: pnpm 11 made "ignored build scripts" a FATAL error (ERR_PNPM_IGNORED_BUILDS),
// which the buildpack can't be told to ignore. pnpm 10.33.2 only warns and exits 0.
//
// SECURITY VALUES. Three plain values of the security event detection come from the git-ignored apps/functions/.env.security
// (this checkout, else the main one) into dist/apps/functions/.env. A missing one is a warning, not a stop. A changed one
// redeploys the functions that read it. A value the live functions have and this deploy lacks stops it, unless --without-security-values
// is given: without it the detection would go quiet with nothing but a warning far up in the output.
//
// HELD BACK. beforeSignIn is asked by Firebase Auth at every sign-in with email and password, so it is deployed only when it is
// named, live or not, never with --all: a deploy registers it, and would switch it on again after an emergency. It counts as
// deployed only when its registration is confirmed. When a blocking function is live but gone from the source the run stops:
// deleting it while it is registered locks every user out.
//
// STOPS BEFORE ANYTHING IS DEPLOYED. (1) The checkout lacks commits of the live functions (an old worktree): the deploy would
// take live code back; --allow-older does it on purpose. (2) A secret of the source has no enabled version: firebase-tools
// would ask for a value in the middle of the run, and Ctrl+C there only ended the batch (2026-12-19). firebase runs with
// --non-interactive, so it never asks: what it would ask is an error of that batch (a higher minimum bill needs
// FUNCTIONS_FORCE=1), and Ctrl+C always ends the whole run.
//
// Usage:
//   node scripts/deploy-functions.mjs                # deploy the CHANGED functions
//   node scripts/deploy-functions.mjs --dry-run      # list what would deploy and why; deploy nothing
//   node scripts/deploy-functions.mjs fnA fnB        # deploy these (plus nothing else), always
//   node scripts/deploy-functions.mjs --all          # deploy every function
//   node scripts/deploy-functions.mjs --without-security-values   # the security values were removed on purpose
//   node scripts/deploy-functions.mjs --allow-older   # go back to an older commit on purpose
//   node scripts/deploy-functions.mjs --adopt        # record functions without a record as current when
//                                                    # their live revision is newer than every commit to
//                                                    # their sources (bootstrap); deploy the rest
// Env:
//   FUNCTIONS_PNPM=11.9.0     # try a different buildpack pin (canary-gated)
//   FUNCTIONS_CANARY=getEcho  # override the canary function (default: getEcho)
//   FUNCTIONS_FORCE=1         # pass --force to every batch (batches with a retry:true trigger get it anyway)
//   FUNCTIONS_BATCH=20        # functions per firebase deploy call
//   FUNCTIONS_PAUSE=60        # seconds between batches (retries: batches of 12, 90 s)
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, resolve } from 'node:path';
import { transformSync } from 'esbuild';
import { readManifest, splitFunctions } from './split-functions.mjs';
import { openWindowSafe } from './security-window.mjs';
import { deployMinutes } from './security-window.logic.mjs';
import { adoptable, priorParamLists, sharedParams, closure, functionHash, functionPackages, globalRoots, LEGACY, loadedFiles, mainSkeleton, planDeploy, staleStateNames, resolveDefinition,
  resolveSpecifier, runtimeClosure, runtimeHash, sha, stableStringify, stateWrite, HELD_BACK, withoutHeldBack, heldBackLine, isHeldBack, authTriggerKey, registrationOf, confirmed, deployGroups, switchOnNotice, failureHints, parseExports, lostSecurityValues, securityEnv, findSecurityEnv, usesSecurityEnv, withSecurityEnv, olderThanLive, olderThanLiveText, neededSecrets, interrupted } from './deploy-functions.logic.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = join(repoRoot, 'dist/apps/functions');
const verifiedPath = join(repoRoot, 'scripts/functions-pnpm-verified.json');
const MAIN = 'apps/functions/src/main.ts';
const PROJECT = JSON.parse(readFileSync(join(repoRoot, '.firebaserc'), 'utf8')).projects?.default;
const STATE = 'function-deploy-state';
const SPLIT_FILES = ['scripts/split-functions.mjs', 'scripts/split-functions.logic.mjs'];   // they shape every deployed file

// Silence the DEP0040 "punycode is deprecated" warning from firebase-tools. Node >= 21.3.
process.env.NODE_OPTIONS = ['--disable-warning=DEP0040', process.env.NODE_OPTIONS].filter(Boolean).join(' ');

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', cwd: repoRoot, ...opts });
const capture = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 256 << 20, ...opts });
const abort = (msg) => { console.error(`\n✖ ${msg}`); process.exit(1); };
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));

const argv = process.argv.slice(2);
const flag = (f) => argv.includes(f);
const DRY = flag('--dry-run');
const ALL = flag('--all');
const ADOPT = flag('--adopt');
const VERBOSE = flag('--verbose');
const WITHOUT_SECURITY = flag('--without-security-values');
const ALLOW_OLDER = flag('--allow-older');
const unknown = argv.filter((a) => a.startsWith('--') && !['--dry-run', '--all', '--adopt', '--verbose', '--without-security-values', '--allow-older'].includes(a));
if (unknown.length) abort(`Unbekannte Option: ${unknown.join(' ')}`);
const named = argv.filter((a) => !a.startsWith('--')).flatMap((a) => a.split(',')).map((s) => s.trim()).filter(Boolean);
const BATCH = Number(process.env.FUNCTIONS_BATCH || 20);
const PAUSE = Number(process.env.FUNCTIONS_PAUSE ?? 60);

const verified = JSON.parse(readFileSync(verifiedPath, 'utf8')).pnpm;
const pin = process.env.FUNCTIONS_PNPM || verified;
const canary = process.env.FUNCTIONS_CANARY || 'getEcho';
if (HELD_BACK.includes(canary)) abort(`${canary} cannot be the canary: every sign-in depends on it.`);

function upgradeFailedHelp(stage) {
  return [
    `${stage} FAILED with pnpm@${pin} (set via FUNCTIONS_PNPM).`,
    `  pnpm 11+ makes ignored build scripts fatal (ERR_PNPM_IGNORED_BUILDS) and the buildpack`,
    `  can't be told to ignore them, so this version likely isn't usable for functions yet.`,
    `  The last known-good pin is pnpm@${verified}.`,
    `  Recover: unset FUNCTIONS_PNPM (or set FUNCTIONS_PNPM=${verified}) and re-run.`,
  ].join('\n');
}

// ---- Google APIs (REST with the gcloud user token) ---------------------------------------------
// A gcloud user token lives ~60 min, a full deploy runs longer: fetch a new one after 45 min and
// after a 401. A dropped connection (fetch failed) is retried too. All calls are reads or a commit
// of whole record documents, so a repeat is harmless.
const TOKEN_TTL_MS = 45 * 60 * 1000;
const GAPI_ATTEMPTS = 3;
let token;
let tokenAt = 0;
function auth(fresh = false) {
  if (fresh || !token || Date.now() - tokenAt > TOKEN_TTL_MS) {
    token = capture('gcloud', ['auth', 'print-access-token']).trim();
    tokenAt = Date.now();
  }
  return token;
}
async function gapi(url, init = {}) {
  const what = `${init.method ?? 'GET'} ${url.split('?')[0]}`;
  let fresh = false;
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${auth(fresh)}`, 'x-goog-user-project': PROJECT, 'Content-Type': 'application/json', ...init.headers } });
    } catch (e) {
      if (attempt >= GAPI_ATTEMPTS) throw e;
      console.warn(`  ${what}: ${e.message} — retrying (${attempt}/${GAPI_ATTEMPTS - 1})`);
      await sleep(10 * attempt);
      continue;
    }
    fresh = res.status === 401;
    if (fresh && attempt < GAPI_ATTEMPTS) continue;
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(`${what} → ${res.status} ${body.error?.message ?? ''}`), { status: res.status });
    return body;
  }
}

/** Live functions in all regions: { name: GCF v2 function }. */
async function listLive() {
  const out = {};
  let page = '';
  do {
    const r = await gapi(`https://cloudfunctions.googleapis.com/v2/projects/${PROJECT}/locations/-/functions?pageSize=1000${page ? `&pageToken=${page}` : ''}`);
    for (const f of r.functions ?? []) out[f.name.split('/').pop()] = f;
    page = r.nextPageToken;
  } while (page);
  return out;
}

const FS = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const fromFields = (f = {}) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.stringValue ?? v.booleanValue ?? null]));

async function readState() {
  const out = {};
  let page = '';
  do {
    const r = await gapi(`${FS}/${STATE}?pageSize=300${page ? `&pageToken=${page}` : ''}`);
    for (const d of r.documents ?? []) out[d.name.split('/').pop()] = fromFields(d.fields);
    page = r.nextPageToken;
  } while (page);
  return out;
}

async function writeState(records) {
  const entries = Object.entries(records);
  for (let i = 0; i < entries.length; i += 400) {
    await gapi(`${FS}:commit`, { method: 'POST', body: JSON.stringify({
      writes: entries.slice(i, i + 400).map(([name, rec]) => stateWrite(`projects/${PROJECT}/databases/(default)/documents/${STATE}/${name}`, rec)),
    }) });
  }
}

/** Latest version number per secret: { NAME: '4' }. */
async function latestSecretVersions(names) {
  const out = {};
  await Promise.all([...names].map(async (n) => {
    try {
      const v = await gapi(`https://secretmanager.googleapis.com/v1/projects/${PROJECT}/secrets/${n}/versions/latest`);
      out[n] = v.name.split('/').pop();
    } catch (e) { console.warn(`  ⚠ secret ${n}: ${e.message}`); }
  }));
  return out;
}

/** The secrets without an enabled latest version. One that cannot be read (no permission, network) only warns. */
async function secretsWithoutValue(names) {
  const out = await Promise.all(names.map(async (n) => {
    try {
      const v = await gapi(`https://secretmanager.googleapis.com/v1/projects/${PROJECT}/secrets/${n}/versions/latest`);
      return v.state === 'ENABLED' ? null : n;
    } catch (e) {
      if (e.status === 404) return n;
      console.warn(`  ⚠ secret ${n}: ${e.message}`);
      return null;
    }
  }));
  return out.filter(Boolean).sort();
}

/** The blocking functions registered with Firebase Auth, null when they cannot be read. Only these fields: the config holds keys. */
async function readAuthConfig() {
  try {
    return await gapi(`https://identitytoolkit.googleapis.com/admin/v2/projects/${PROJECT}/config?fields=blockingFunctions.triggers`);
  } catch (e) {
    console.warn(`  ⚠ ${e.message}`);
    return null;
  }
}

// ---- 1. Build, pin, prune ----------------------------------------------------------------------
run('pnpm', ['run', 'build:functions']);
// The metafile (apps/functions/project.json "metafile": true) must not ship to Cloud Build.
const metaPath = join(repoRoot, 'dist/functions-meta.json');
renameSync(join(distDir, 'meta.json'), metaPath);
const distPkgPath = join(distDir, 'package.json');
const distPkg = JSON.parse(readFileSync(distPkgPath, 'utf8'));
distPkg.packageManager = `pnpm@${pin}`;
writeFileSync(distPkgPath, JSON.stringify(distPkg, null, 2));
try {
  // NOTE: do NOT pass --ignore-workspace here. The artifact ships its own pnpm-workspace.yaml
  // (supply-chain `overrides` + `dangerouslyAllowAllBuilds`); ignoring it drops the overrides
  // from the lockfile → ERR_PNPM_LOCKFILE_CONFIG_MISMATCH in the buildpack.
  run('pnpm', ['install', '--prod', '--no-frozen-lockfile'], { cwd: distDir });
} catch (e) {
  if (pin !== verified) abort(upgradeFailedHelp('Local prune'));
  throw e;
}

// Values of the security event detection (apps/functions/.env.security, git-ignored) → the `.env` firebase-tools deploys.
// Always written, also empty: the build does not clean a value that was removed since.
const securityFile = findSecurityEnv(repoRoot, resolve(repoRoot, capture('git', ['rev-parse', '--git-common-dir']).trim()), existsSync);
const security = securityEnv(securityFile.found ? readFileSync(securityFile.file, 'utf8') : null);
writeFileSync(join(distDir, '.env'), security.file);
const warnSecurityEnv = () => {
  (securityFile.found ? console.log : console.warn)(`\n  ${securityFile.found ? '' : '⚠ '}${securityFile.note}`);
  for (const w of security.warnings) console.warn(`  ⚠ ${w}`);
  if (security.warnings.length) console.warn('    Set them with: scripts/security-audit-setup.sh values');
};
warnSecurityEnv();

// ---- 2. Hash every function ---------------------------------------------------------------------
console.log('\nAnalysing which functions changed…');
const manifestPath = join(repoRoot, 'dist/functions-manifest.json');
const manifest = readManifest(distDir, manifestPath, PROJECT);
const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
const { inputs } = meta;
const has = (f) => f in inputs;
const readFile = (f) => readFileSync(join(repoRoot, f), 'utf8');

const outputInputs = Object.values(meta.outputs)[0]?.inputs ?? {};
const transform = (text, path) => transformSync(text, {
  loader: path.endsWith('.tsx') ? 'tsx' : path.endsWith('.ts') ? 'ts' : 'js', minifyWhitespace: true, legalComments: 'none',
  tsconfigRaw: { compilerOptions: { experimentalDecorators: true } },
}).code;
const fileHashes = new Map();
const fileHash = (f) => {
  if (!fileHashes.has(f)) {
    fileHashes.set(f, runtimeHash({ path: f, text: readFileSync(join(repoRoot, f), 'utf8'), bytesInOutput: outputInputs[f]?.bytesInOutput, transform }));
  }
  return fileHashes.get(f);
};
const versionOf = (pkg) => {
  try { return JSON.parse(readFileSync(join(distDir, 'node_modules', pkg, 'package.json'), 'utf8')).version; } catch { return 'missing'; }
};
const bundledVersions = new Map();
const bundledVersionOf = (dir) => {
  if (!bundledVersions.has(dir)) {
    let v;
    try { v = JSON.parse(readFileSync(join(repoRoot, dir, 'package.json'), 'utf8')).version; } catch { v = 'missing'; }
    bundledVersions.set(dir, v);
  }
  return bundledVersions.get(dir);
};
const dirHash = (dir) => {
  if (!existsSync(dir)) return null;
  const walk = (d) => readdirSync(d).sort().flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [[relative(dir, join(d, n)), sha(readFileSync(join(d, n)))]]));
  return sha(stableStringify(walk(dir)));
};

// Which main.ts imports carry functions, and where each function is defined.
const mainExports = parseExports(readFile(MAIN), MAIN);
const functionModules = new Set();
for (const e of mainExports.exports.values()) if (e.kind === 'from') functionModules.add(resolveSpecifier(MAIN, e.spec, has));
for (const s of mainExports.stars) functionModules.add(resolveSpecifier(MAIN, s, has));
const projectJson = JSON.parse(readFile('apps/functions/project.json'));
const shared = closure(inputs, globalRoots(inputs, MAIN, functionModules));
const splitHashes = SPLIT_FILES.map((f) => sha(transformSync(readFile(f), { loader: 'js', minifyWhitespace: true, legalComments: 'none' }).code));
const sharedSrc = functionHash({ files: shared.files, externals: shared.externals, endpoint: null, globalHash: '', fileHash, versionOf }).src;
const allParams = manifest.params ?? [];
const globalHashOf = (split, params) => sha(stableStringify({
  shared: sharedSrc,
  main: sha(mainSkeleton(readFile(MAIN))),
  build: projectJson.targets.build.options,
  prod: projectJson.targets.build.configurations?.production,
  pin, node: distPkg.engines?.node,
  firebase: JSON.parse(readFile('firebase.json')).functions,
  assets: dirHash(join(repoRoot, 'apps/functions/src/assets')),
  split,
  params, requiredAPIs: manifest.requiredAPIs ?? [],
}));
const globalHash = globalHashOf(splitHashes, sharedParams(allParams));
const priorGlobals = new Set(priorParamLists(allParams).map((params) => globalHashOf(splitHashes, params)));
const legacyGlobalHash = globalHashOf(LEGACY.split, allParams);

// ---- 2b. One file per function module -----------------------------------------------------------
console.log('Splitting the bundle and loading every module on its own…');
let split;
try { split = await splitFunctions({ repoRoot, distDir, meta, manifest, project: PROJECT }); } catch (e) { abort(e.message); }
console.log(`  ${split.modules} modules, ${split.files} files, ${(split.bytes / 1048576).toFixed(1)} MB; highest memory after loading: ${split.max.rss} MB (${split.max.file})`);

const local = {};
const legacy = {};
const closures = {};
const packagesOf = {};
const securityReaders = [];
const unresolved = [];
const unloaded = [];
const moduleOf = new Map(split.plan.flatMap((m) => m.names.map(([name]) => [name, m.entry])));
const loadedByModule = new Map();
const loadedOf = (entry) => {
  if (!loadedByModule.has(entry)) loadedByModule.set(entry, loadedFiles(split.outputs, `split:${entry}`));
  return loadedByModule.get(entry);
};
for (const [name, endpoint] of Object.entries(manifest.endpoints)) {
  const id = endpoint.entryPoint ?? name;
  const def = resolveDefinition(id, MAIN, { readFile, has });
  if (!def) unresolved.push(name);
  const c = closure(inputs, [def ?? MAIN]); // unresolvable → the whole bundle (always safe)
  legacy[name] = functionHash({ files: c.files, externals: c.externals, endpoint, globalHash: legacyGlobalHash, fileHash, versionOf, schema: LEGACY.schema });
  const loaded = moduleOf.has(id) ? loadedOf(moduleOf.get(id)) : null;
  if (!loaded) unloaded.push(name);
  const r = loaded ? runtimeClosure(inputs, c.files, loaded) : c; // no split module → the import closure (always safe)
  closures[name] = r.files;
  packagesOf[name] = functionPackages({ files: r.files, externals: r.externals, versionOf, bundledVersionOf });
  const usesEnv = usesSecurityEnv([...r.files].filter((f) => f.includes('/security/')).map(readFile));
  if (usesEnv && !isHeldBack(name, named)) securityReaders.push(name); // a held back one must not stop the others
  local[name] = functionHash({ files: r.files, externals: r.externals, endpoint: withSecurityEnv(endpoint, security.values, usesEnv), globalHash, fileHash, versionOf });
}
if (unresolved.length) console.warn(`  ⚠ ${unresolved.length} function(s) not traced to their file, hashed over the whole bundle: ${unresolved.join(', ')}`);
if (unloaded.length) console.warn(`  ⚠ ${unloaded.length} function(s) not found in the split, hashed over their whole import closure: ${unloaded.join(', ')}`);
const unknownNamed = named.filter((n) => !local[n]);
if (unknownNamed.length) abort(`Nicht im Quellcode: ${unknownNamed.join(', ')}`);

// ---- 3. Plan --------------------------------------------------------------------------------------
const [live, state] = await Promise.all([listLive(), readState()]);
const lost = lostSecurityValues(securityReaders.map((n) => live[n]), security.values);
if (lost.length && !WITHOUT_SECURITY) {
  const what = `The live functions have ${lost.join(' and ')}, this deploy does not. ${securityFile.note}.`;
  if (!DRY) abort(`${what}\n  Restore the file, or run this again with --without-security-values.`);
  console.warn(`\n  ⚠ ${what} The real deploy stops here.`);
}
const secretNames = new Set(Object.values(live).flatMap((f) => (f.serviceConfig?.secretEnvironmentVariables ?? []).map((s) => s.secret)));
const latestSecrets = await latestSecretVersions(secretNames);
const plan = withoutHeldBack(planDeploy({ local, live, state, latestSecrets, forced: named, all: ALL, legacy, priorGlobals }), live, named);
// Before anything is written or deployed.
if (plan.gone.length) {
  abort([
    `${plan.gone.join(', ')}: live, but no longer in the source. Firebase Auth may still ask this function at every sign-in.`,
    '  Nothing was deployed or deleted. Deleting it while it is registered locks every user of every app out. Either restore the code, or:',
    '    1. Firebase console › Authentication › Settings › Blocking functions: set it to «None» and save.',
    '    2. Sign in to an app with email and password to check.',
    `    3. firebase functions:delete ${plan.gone.join(' ')} --region=europe-west6`,
  ].join('\n'));
}
// Named functions: deploy exactly those.
if (named.length) plan.deploy = plan.deploy.filter((d) => named.includes(d.name));

const head = capture('git', ['rev-parse', 'HEAD']).trim();

// Stops before anything is written or deployed; a dry run only says so.
const stop = (msg) => { if (!DRY) abort(msg); console.warn(`\n  ⚠ ${msg}\n  The real deploy stops here.`); };
// Commits by content (--cherry-pick): a commit that was rebased since its deploy is not missing.
const missingCommits = (commit) => {
  try {
    execFileSync('git', ['cat-file', '-e', `${commit}^{commit}`], { cwd: repoRoot, stdio: 'ignore' });
  } catch { return null; }
  return capture('git', ['log', '--cherry-pick', '--right-only', '--no-merges', '--format=%h %s', `HEAD...${commit}`, '--', 'apps/functions', 'libs', 'pnpm-lock.yaml']).split('\n').filter(Boolean);
};
if (!ALLOW_OLDER) {
  const older = olderThanLive({ deploy: plan.deploy, state, missing: missingCommits });
  if (older.length) stop(olderThanLiveText(older, head));
}
const bound = neededSecrets(manifest);
const withoutValue = plan.deploy.length ? await secretsWithoutValue(Object.keys(bound)) : [];
if (withoutValue.length) {
  stop([
    'Nothing was deployed: these secrets have no value yet. Check in the plan of the feature which value belongs there, never invent one.',
    ...withoutValue.map((n) => `  firebase functions:secrets:set ${n} --project ${PROJECT}${bound[n].length ? `   # for ${bound[n].slice(0, 5).join(', ')}${bound[n].length > 5 ? ` and ${bound[n].length - 5} more` : ''}` : ''}`),
  ].join('\n'));
}

const dirtyFiles = new Set(capture('git', ['status', '--porcelain', '--untracked-files=all']).split('\n').filter(Boolean).map((l) => l.slice(3).split(' -> ').pop()));
const record = (name, liveFn, extra = {}) => ({
  ...local[name], fbHash: liveFn.labels?.['firebase-functions-hash'], updateTime: liveFn.updateTime, commit: head,
  dirty: [...closures[name]].some((f) => dirtyFiles.has(f)), recordedAt: new Date().toISOString(), packages: packagesOf[name], packagesAt: new Date().toISOString(), ...extra,
});

// Bootstrap: functions whose only reason is a missing/foreign record and whose live revision is newer
// than every commit to their sources.
if (ADOPT) {
  const times = new Map();
  let current = null;
  for (const line of capture('git', ['log', '--format=%x01%cI', '--name-only', '--', 'apps/functions', 'libs', 'pnpm-lock.yaml', 'scripts/functions-pnpm-verified.json', ...SPLIT_FILES]).split('\n')) {
    if (line.startsWith('\x01')) current = line.slice(1);
    else if (line && !times.has(line)) times.set(line, current);
  }
  const lastChange = (f) => times.get(f.includes('node_modules/') ? 'pnpm-lock.yaml' : f) ?? null;
  const SOFT = new Set(['no deploy record', 'deployed outside this script since']);
  plan.adopted = [];
  const adopted = {};
  plan.deploy = plan.deploy.filter(({ name, reasons }) => {
    if (named.length || ALL || !reasons.every((r) => SOFT.has(r))) return true;
    // Files that emit no code (types, tree-shaken) cannot make a deployed revision stale.
    const files = [...closures[name]].filter((f) => f !== MAIN && fileHash(f) !== 'no-runtime-code').concat(['scripts/functions-pnpm-verified.json', ...SPLIT_FILES]);
    if (!adoptable({ updateTime: live[name]?.updateTime, files, lastChange, dirty: new Set([...dirtyFiles].filter((f) => f !== MAIN)) })) return true;
    adopted[name] = record(name, live[name], { adopted: true });
    plan.adopted.push(name);
    return false;
  });
  if (!DRY && Object.keys(adopted).length) await writeState(adopted);
}

// Records of the hash recipe before v2 (LEGACY) whose function is unchanged: re-record, do not redeploy.
if (plan.migrate.length) {
  console.log(`\n${plan.migrate.length} unchanged function(s) recorded under the previous hash recipe — ${DRY ? 'would be re-recorded' : 're-recording'} with the new one.`);
  if (!DRY) await writeState(Object.fromEntries(plan.migrate.map((n) => [n, record(n, live[n], { migrated: true })])));
}

// "Why" detail for code changes: files of the closure that changed since the recorded commit.
const diffs = new Map();
const changedFiles = (name) => {
  const c = state[name]?.commit;
  if (!c) return [];
  if (!diffs.has(c)) {
    try { diffs.set(c, new Set([...capture('git', ['diff', '--name-only', c]).split('\n').filter(Boolean), ...dirtyFiles])); } catch { diffs.set(c, new Set()); }
  }
  return [...closures[name]].filter((f) => diffs.get(c).has(f));
};

console.log(`\n${Object.keys(local).length} functions in the source, ${plan.deploy.length} to deploy, ${plan.skip.length} unchanged${plan.adopted ? `, ${plan.adopted.length} adopted as current (live revision newer than every commit to their sources)` : ''}.`);
const wrap = (names) => names.reduce((lines, n) => {
  const last = lines.at(-1);
  if (last && last.length + n.length < 100) lines[lines.length - 1] = `${last}, ${n}`; else lines.push(n);
  return lines;
}, []).map((l) => `    ${l}`).join('\n');
const byReason = Object.groupBy(plan.deploy, (d) => d.reasons.join(', '));
for (const [why, list] of Object.entries(byReason)) {
  console.log(`\n  ${why} (${list.length}):`);
  if (!why.includes('code')) { console.log(wrap(list.map((d) => d.name))); continue; }
  for (const { name } of list) {
    const files = changedFiles(name);
    const shown = files.slice(0, VERBOSE ? files.length : 3).join(', ');
    console.log(`    ${name}${files.length ? `  ← ${shown}${files.length > 3 && !VERBOSE ? ` +${files.length - 3}` : ''}` : ''}`);
  }
}
const held = named.length ? '' : heldBackLine(plan);
if (held) console.log(`\n  ${held}`);
const blocks = (name) => !!authTriggerKey(manifest.endpoints[name]);
const toRegister = plan.deploy.map((d) => d.name).filter(blocks);
if (toRegister.length) {
  const config = await readAuthConfig();
  for (const n of toRegister) {
    const notice = switchOnNotice(n, live[n], registrationOf(config, authTriggerKey(manifest.endpoints[n]), live[n]));
    if (notice) console.warn(`\n  ⚠ ${notice}`);
  }
}
if (plan.orphans.length) console.log(`\n  Live but no longer in the source (not deleted — firebase functions:delete <name> --region=europe-west6):\n    ${plan.orphans.join(', ')}`);

warnSecurityEnv(); // again: the first warning is far up by now

const staleState = staleStateNames(Object.keys(state), Object.keys(local), Object.keys(live));
if (DRY) {
  if (staleState.length) console.log(`\n${staleState.length} record(s) of removed functions would be deleted: ${staleState.join(', ')}`);
  const distinct = new Set(Object.values(packagesOf).flat().map((p) => `${p.name}@${p.version}`));
  console.log(`\n${Object.keys(packagesOf).filter((n) => !isHeldBack(n, named)).length} package lists would be recorded (${distinct.size} distinct packages)`);
  console.log('\n(dry run — nothing deployed)');
  process.exit(0);
}
// Records of functions that are neither in the source nor live would stay «unrecorded» for good.
if (staleState.length && Object.keys(local).length) {
  try {
    for (let i = 0; i < staleState.length; i += 400) {
      await gapi(`${FS}:commit`, { method: 'POST', body: JSON.stringify({
        writes: staleState.slice(i, i + 400).map((n) => ({ delete: `projects/${PROJECT}/databases/(default)/documents/${STATE}/${n}` })),
      }) });
    }
    console.log(`\nDeleted ${staleState.length} record(s) of removed functions: ${staleState.join(', ')}`);
  } catch (e) {
    console.warn(`\nCould not delete the records of removed functions (${staleState.join(', ')}): ${e.message}`);
  }
}
// Unchanged functions keep their record; only their package list is refreshed (masked write).
if (plan.skip.length) {
  const packagesAt = new Date().toISOString();
  await writeState(Object.fromEntries(plan.skip.map(({ name }) => [name, { packages: packagesOf[name], packagesAt }])));
}
if (!plan.deploy.length) { console.log('\n✔ Nothing to deploy.'); process.exit(0); }

// ---- 3b. Deploy window (spec 1.228) ---------------------------------------------------------------
// While functions are created, updated or deleted, the security event detection must not read that as an
// attack (C2) nor lock the project. The window covers the expected duration + 15 min, at most 120 min, and is
// refreshed before every batch; it is closed again on every way out of this process (an 'exit' handler, so
// abort() and a failed deploy close it too). A failure to write it only warns. A dry run never gets here.
// The id makes the window this process's own: closing it does not end the window of another deploy or of the operator.
const windowId = `functions-${process.pid}-${Date.now()}`;
let windowOpened = false;
const refreshWindow = async (count, size, pause) => {
  if (await openWindowSafe('deploy', deployMinutes(count, size, pause), { id: windowId })) windowOpened = true;
};
process.on('exit', () => {
  if (!windowOpened) return;
  const r = spawnSync('node', [join(repoRoot, 'scripts/security-window.mjs'), 'close', 'deploy', '--id', windowId], { stdio: 'inherit', timeout: 30_000 });
  if (r.status !== 0) console.warn('  ⚠ Could not close the deploy window; it ends by itself at its end time.');
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(130));
await refreshWindow(plan.deploy.length, BATCH, PAUSE);

// ---- 4. Canary (only when trying a pin other than the last-verified one) -------------------------
if (pin !== verified) {
  console.log(`\n⚠ Trying buildpack pnpm pin ${verified} → ${pin}. Canary-deploying '${canary}' to verify the buildpack…`);
  try { run('firebase', ['deploy', '--non-interactive', '--only', `functions:${canary}`]); } catch (e) {
    if (interrupted(e)) process.exit(130);
    abort(upgradeFailedHelp('Canary build'));
  }
  writeFileSync(verifiedPath, JSON.stringify({ pnpm: pin, _comment: JSON.parse(readFileSync(verifiedPath, 'utf8'))._comment }, null, 2) + '\n');
  console.log(`\n✔ Canary passed. Recorded pnpm@${pin} as verified — commit scripts/functions-pnpm-verified.json.`);
}

const targets = plan.deploy.map((d) => d.name);

// Every function that binds the receiver's secrets needs WEBHOOK_SELFTEST_SECRET (spec 1.143).
const SELFTEST_SECRET_USERS = ['webhooks', 'webhookSelftestScheduled', 'runWebhookSelftestNow'];
if (targets.some((t) => SELFTEST_SECRET_USERS.includes(t))) {
  try {
    execFileSync('gcloud', ['secrets', 'describe', 'WEBHOOK_SELFTEST_SECRET', `--project=${PROJECT}`], { stdio: 'ignore' });
  } catch {
    abort('Secret WEBHOOK_SELFTEST_SECRET fehlt (oder gcloud ist nicht angemeldet). Setzen mit:\n  firebase functions:secrets:set WEBHOOK_SELFTEST_SECRET   # beliebiger zufälliger Wert');
  }
}

// ---- 5. Deploy in batches, verify each function against the live revision -----------------------
const retrying = new Set(Object.entries(manifest.endpoints).filter(([, e]) => e.eventTrigger?.retry).map(([n]) => n));
const ok = new Set();
const errors = {};
const registrations = {};
async function deployRound(names, size, pause, label) {
  const groups = deployGroups(names, size, blocks);
  for (const [i, group] of groups.entries()) {
    await refreshWindow(groups.slice(i).flat().length, size, pause);
    const force = process.env.FUNCTIONS_FORCE === '1' || group.some((n) => retrying.has(n)) ? ['--force'] : [];
    const start = new Date().toISOString();
    console.log(`\n${label} ${i + 1}/${groups.length}: ${group.join(', ')}${force.length ? ' (--force)' : ''}`);
    let threw = false;
    try { run('firebase', ['deploy', '--non-interactive', '--only', group.map((n) => `functions:${n}`).join(','), ...force]); } catch (e) {
      if (interrupted(e)) { console.error('\n✖ Stopped. What this batch already sent may still go live; the next run picks it up.'); process.exit(130); }
      threw = true;
      errors[group.join()] = e.message;
    }
    const now = await listLive();
    const done = {};
    const config = group.some(blocks) ? await readAuthConfig() : null;
    for (const n of group) {
      const blocking = blocks(n);
      if (blocking) registrations[n] = registrationOf(config, authTriggerKey(manifest.endpoints[n]), now[n]);
      if (confirmed({ liveFn: now[n], startIso: start, blocking, threw, registration: registrations[n] })) { ok.add(n); done[n] = record(n, now[n]); }
    }
    if (Object.keys(done).length) await writeState(done);
    console.log(`  → ${Object.keys(done).length}/${group.length} updated`);
    if (i < groups.length - 1 && pause) await sleep(pause);
  }
}

console.log(`\nDeploying ${targets.length} function(s) in batches of ${BATCH} (buildpack pnpm@${pin})…`);
await deployRound(targets, BATCH, PAUSE, 'Batch');
for (let round = 1; round <= 2; round++) {
  // never a blocking function: somebody may have switched it off in the meantime, and a retry would switch it on again
  const failed = targets.filter((n) => !ok.has(n) && !blocks(n));
  if (!failed.length) break;
  console.log(`\n${failed.length} function(s) not updated — retry ${round}/2 in batches of 12 after 90 s…`);
  await sleep(90);
  await deployRound(failed, 12, 90, `Retry ${round}`);
}

// ---- 6. Report ----------------------------------------------------------------------------------
const failed = targets.filter((n) => !ok.has(n));
console.log(`\n=== Functions deploy: ${ok.size} updated, ${failed.length} failed, ${plan.skip.length} unchanged (skipped) ===`);
for (const n of targets) console.log(`  ${ok.has(n) ? '✔' : '✖'} ${n}`);
if (failed.length) {
  console.log(`\n${failureHints(failed, blocks, registrations).join('\n')}`);
}

// Receiver self-test (spec 1.143) when the deploy touched the webhook path.
const SELFTEST_TRIGGERS = ['webhooks', 'onWebhookEvent', 'webhookSelftestScheduled'];
if ([...ok].some((t) => SELFTEST_TRIGGERS.includes(t))) {
  const job = 'firebase-schedule-webhookSelftestScheduled-europe-west6';
  try {
    run('gcloud', ['scheduler', 'jobs', 'run', job, '--location=europe-west6', `--project=${PROJECT}`]);
    console.log('\n✔ Webhook-Selbsttest gestartet — Ergebnis in ~1 min auf der AOC-Statusseite («Webhook-Empfang»).');
  } catch {
    console.error(`\n⚠ Webhook-Selbsttest konnte nicht gestartet werden (gcloud scheduler jobs run ${job}). Deploy bleibt bestehen.`);
  }
}
process.exit(failed.length ? 1 : 0);
