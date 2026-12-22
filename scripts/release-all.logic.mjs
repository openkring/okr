// Pure logic for the all-apps release (scripts/release-all.mjs). No fs, no child_process, no
// network: everything here takes plain values and returns plain values, so it is unit-tested in
// scripts/release-all.logic.test.mjs and the orchestrator only wires it to the outside world.

const SEMVER = /^\d+\.\d+\.\d+$/;
const SENTRY_KEYS = ['SENTRY_AUTH_TOKEN', 'SENTRY_ORG', 'SENTRY_PROJECT'];

// ---- arguments -----------------------------------------------------------
export function parseReleaseArgs(argv) {
  const out = {
    target: null, kind: null, native: false, yes: false, acceptDrift: false,
    acceptMenuLabels: false, dryRun: false, failAt: null, concurrency: 3,
    minVersion: null, forceUpdate: false,
  };
  const flags = {
    '--native': 'native', '--yes': 'yes', '--accept-drift': 'acceptDrift',
    '--accept-menu-labels': 'acceptMenuLabels', '--dry-run': 'dryRun', '--force-update': 'forceUpdate',
  };
  const positional = [];
  for (const a of argv) {
    if (flags[a]) out[flags[a]] = true;
    else if (a.startsWith('--fail-at=')) out.failAt = a.slice('--fail-at='.length);
    else if (a.startsWith('--concurrency=')) {
      const v = a.slice('--concurrency='.length);
      if (!/^\d+$/.test(v) || Number(v) < 1) throw new Error(`Invalid --concurrency: ${v} (expected an integer >= 1)`);
      out.concurrency = Number(v);
    } else if (a.startsWith('--min-version=')) {
      const v = a.slice('--min-version='.length);
      if (!SEMVER.test(v)) throw new Error(`Invalid --min-version: ${v} (expected x.y.z)`);
      out.minVersion = v;
    } else if (a.startsWith('--')) throw new Error(`Unknown flag: ${a}`);
    else positional.push(a);
  }
  if (positional.length > 2) throw new Error(`Unexpected argument: ${positional[2]}`);
  [out.target = null, out.kind = null] = positional;
  return out;
}

// ---- single app ------------------------------------------------------------
// A single app either gets a new patch version, or is re-deployed at the version already cut and
// tagged ("repair"). Minor and major versions always go through `all`. minVersion and forceUpdate
// are global, so a run that leaves apps out must not touch them: it would lock the other apps'
// users out of a build that was never deployed for them. Websites keep their own bump flow.
// null = fine.
export function singleAppProblem({ app, kind, tagExists, matchesTag = true, tag = 'v<version>', minVersion = null, forceUpdate = false }) {
  if (!app.endsWith('-app')) return null;
  if (kind === 'patch') {
    return minVersion || forceUpdate
      ? '--min-version and --force-update apply to every app: they are only allowed with `all`.'
      : null;
  }
  if (kind !== 'none')
    return `A minor or major version goes through \`all\`: node scripts/release.mjs all ${kind}. A single app takes a patch (node scripts/release.mjs ${app} patch) or a repair at the current version (node scripts/release.mjs ${app} none).`;
  if (!tagExists)
    return `Repair re-deploys a version that was already cut, but the current version has no tag. Cut one first: node scripts/release.mjs ${app} patch, or release through \`all\`.`;
  if (!matchesTag)
    return `The working tree does not match the release tag ${tag}: a repair must build exactly what the tag shipped. Either cut a new version (pnpm release ${app} patch, or release through \`all\`), or check out the tag state in a full checkout (git checkout ${tag} --recurse-submodules, with the app submodules initialised and the app .env files present) and run  pnpm release ${app} none  there, answering y at "Not on main".`;
  return null;
}

// ---- concurrency ---------------------------------------------------------
// Runs worker(item) for every item with at most `limit` in flight. Never rejects: a throwing
// (or synchronously throwing) worker becomes { ok: false, error }. Results are in input order.
export async function runPool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      const item = items[i];
      const t0 = Date.now();
      try {
        await worker(item);
        results[i] = { item, ok: true, error: null, ms: Date.now() - t0 };
      } catch (error) {
        results[i] = { item, ok: false, error, ms: Date.now() - t0 };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, lane));
  return results;
}

// ---- .env inspection -----------------------------------------------------
// `KEY=value` or `export KEY=value`, KEY at the start of a line. Lines inside a multi-line quoted
// value (the indented JSON of FIREBASE_WEBAPP_CONFIG) never match.
const ASSIGN = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;

export function missingSentryVars(envText) {
  const set = new Set();
  for (const line of envText.split('\n')) {
    const m = ASSIGN.exec(line);
    if (m && m[2].trim().replace(/^(['"])(.*)\1$/, '$2').trim() !== '') set.add(m[1]);
  }
  return SENTRY_KEYS.filter((k) => !set.has(k));
}

// Value of KEY in a .env text, or null when absent/empty. Same line grammar as ASSIGN: optional
// `export`, a quoted value may run over several lines (closing quote of the same kind), an unquoted
// one ends at the line end (a trailing ` # comment` is dropped, as bash `source` would).
export function envValue(envText, key) {
  const re = new RegExp(`^\\s*(?:export\\s+)?${key}=(['"]?)`, 'm');
  const m = re.exec(envText);
  if (!m) return null;
  const start = m.index + m[0].length;
  let raw;
  if (m[1]) {
    const end = envText.indexOf(m[1], start);
    raw = envText.slice(start, end === -1 ? undefined : end);
  } else {
    const eol = envText.indexOf('\n', start);
    raw = envText.slice(start, eol === -1 ? undefined : eol).replace(/\s+#.*$/, '');
  }
  raw = raw.trim();
  return raw === '' ? null : raw;
}

// Copies each of `keys` from envText into `env` (a process.env-like object) when `env` has no
// non-empty value for it. Returns the names it filled — never the values, so callers can log it.
export function fillMissingEnv(envText, keys, env) {
  const filled = [];
  for (const key of keys) {
    if (env[key]) continue;
    const v = envValue(envText, key);
    if (v !== null) { env[key] = v; filled.push(key); }
  }
  return filled;
}

export function appEnvKeys(envTexts) {
  const keys = new Set();
  for (const text of envTexts) {
    for (const line of text.split('\n')) {
      if (line.trimStart().startsWith('#')) continue;
      const m = ASSIGN.exec(line);
      if (m) keys.add(m[1]);
    }
  }
  return keys;
}

// Real apps/*/.env files hold the config as multi-line JSON in single quotes:
//   FIREBASE_WEBAPP_CONFIG='{\n  "apiKey": "...",\n  "appId": "...", ...\n}'
// A one-line form and an unquoted form are accepted too.
export function firebaseAppId(envText) {
  const m = /^\s*(?:export\s+)?FIREBASE_WEBAPP_CONFIG=(['"]?)/m.exec(envText);
  if (!m) return null;
  const start = m.index + m[0].length;
  let raw;
  if (m[1] === "'") {
    const end = envText.indexOf("'", start);
    raw = envText.slice(start, end === -1 ? undefined : end);
  } else {
    const eol = envText.indexOf('\n', start);
    raw = envText.slice(start, eol === -1 ? undefined : eol);
  }
  try {
    const id = JSON.parse(raw).appId;
    if (typeof id === 'string' && id) return id;
  } catch { /* fall through to the pattern */ }
  return /"appId"\s*:\s*"([^"]+)"/.exec(raw)?.[1] ?? null;
}

// ---- built bundle check --------------------------------------------------
export function bundleConfigProblem(bundleText, ownAppId, otherAppIds) {
  if (!ownAppId) return 'cannot check the bundle: this app has no appId in its FIREBASE_WEBAPP_CONFIG';
  // Same rule as fastlane's gate_production!: every production flag must be !0, none may be !1.
  if (!bundleText.includes('production:!0')) return 'bundle is a development build (production:!0 not found)';
  if (bundleText.includes('production:!1')) return 'bundle is not a pure production build (production:!1 found as well)';
  // Since 1.116 all tenant web builds share one Firebase web app, so another app's id equal to our
  // own is not foreign; only a different id in the bundle means a mixed-up config.
  const foreign = otherAppIds.find((id) => id && id !== ownAppId && bundleText.includes(id));
  if (foreign) return `bundle contains another app's id (${foreign})`;
  if (!bundleText.includes(ownAppId)) return `bundle does not contain its own appId (${ownAppId})`;
  return null;
}

// ---- app-version doc -----------------------------------------------------
// Field paths for firestore.doc('app-version/app-version').update(...). The deployed.<key> key is
// the app name without "-app" (same as appKey in release.mjs). latestVersion only moves when the
// prod app itself was verified, since only its users see the in-app update prompt.
export function appVersionPatch({ version, verifiedApps, prodApp, minVersion, forceUpdate }) {
  const patch = {};
  for (const app of verifiedApps) patch[`deployed.${app.replace(/-app$/, '')}`] = version;
  if (verifiedApps.includes(prodApp)) patch.latestVersion = version;
  if (minVersion) patch.minVersion = minVersion;
  if (forceUpdate === true) patch.forceUpdate = true;
  return patch;
}

// ---- native platforms ----------------------------------------------------
// The native lanes of a run, in the order they must run. `iosWebConfigs` is
// fastlane/ios-web-configuration.json (app -> web configuration of its iOS build; an app that is not
// listed ships `production`). `reuseWeb: false` marks a lane that builds its own web configuration
// (kring-app iOS ships `portal`, spec 1.179). Such a lane overwrites dist/apps/<app>, so it runs
// after every lane that reuses the release's production dist.
export function nativeTargets(apps, exists, iosWebConfigs = {}) {
  const out = [];
  for (const app of apps) {
    for (const platform of ['android', 'ios']) {
      if (!exists(`apps/${app}/${platform}`)) continue;
      out.push({ app, platform, reuseWeb: platform !== 'ios' || (iosWebConfigs[app] ?? 'production') === 'production' });
    }
  }
  return [...out.filter((t) => t.reuseWeb), ...out.filter((t) => !t.reuseWeb)];
}

// The iOS targets whose git-ignored Firebase config is not in the checkout.
export function missingIosPlists(targets, exists) {
  return targets.filter((t) => t.platform === 'ios')
    .map(({ app }) => ({ app, path: `apps/${app}/ios/App/App/GoogleService-Info.plist` }))
    .filter(({ path }) => !exists(path));
}

// web:reuse makes the lane take the web build in dist/apps/<app>/browser (production gate kept)
// instead of building again.
export function fastlaneCommand({ app, platform, reuseWeb }) {
  const lane = platform === 'android' ? 'android internal' : 'ios beta';
  return `fastlane ${lane} app:${app}${reuseWeb ? ' web:reuse' : ''}`;
}

// ---- summary -------------------------------------------------------------
const mmss = (ms) => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

// Rows without an app are phases that ran one after another (or one wall-clock timer around a
// pooled / parallel phase) and ADD UP to the total. Rows with an app are the per-app detail inside
// such a phase: they overlap each other, so they are displayed but never summed. Every pooled or
// parallel phase therefore contributes exactly one app-less row measuring its real wall-clock.
// Human waits (the go/no-go answer) are not rows, so they are not in the total either.
export function formatSummary(rows) {
  const total = rows.filter((r) => !r.app).reduce((n, r) => n + r.ms, 0);

  const w = (key, min) => Math.max(min, ...rows.map((r) => r[key].length));
  const wStep = w('step', 4);
  const wApp = w('app', 3);
  const line = (step, app, time, status) =>
    `${step.padEnd(wStep)}  ${app.padEnd(wApp)}  ${time.padStart(6)}  ${status}`;
  return [
    line('step', 'app', 'time', 'result'),
    ...rows.map((r) => line(r.step, r.app, mmss(r.ms), r.ok ? 'ok' : 'FAIL')),
    `${'total'.padEnd(wStep)}  ${''.padEnd(wApp)}  ${mmss(total).padStart(6)}`,
    ...(rows.some((r) => r.app) ? ['(total = rows without an app; per-app rows overlap within their phase)'] : []),
  ].join('\n');
}
