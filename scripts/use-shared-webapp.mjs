/**
 * Points a tenant app at the one shared Firebase web app (spec 1.116 option B).
 *
 * All tenant web builds share one Firebase web app registration: the former `scs` web app,
 * renamed `kring-web` (decided 2026-12-22 — scs keeps its FCM web tokens). Its config lives in
 * `apps/scs-app/.env`; this script copies two values from there into another app's `.env`:
 *
 *   FIREBASE_WEBAPP_CONFIG          — apiKey, appId, measurementId, … of the shared app
 *   FIREBASE_APPCHECK_DEBUG_TOKEN   — a debug token already registered under the shared appId
 *                                     (debug tokens are registered per web app)
 *
 * Everything else in the target `.env` (APP_ID, Sentry, Maps keys, …) stays untouched: tenant
 * identity is `tenantId` from the Nx project name, never the Firebase appId.
 *
 * After the switch, release the app and test login and one push (spec §3.3). Browser push tokens
 * of that tenant are re-issued silently on the next app start.
 *
 * USAGE
 *   node scripts/use-shared-webapp.mjs <app>           # dry run: says what would change
 *   node scripts/use-shared-webapp.mjs <app> --write   # rewrites apps/<app>/.env
 *   node scripts/use-shared-webapp.mjs --all [--write] # every apps/*-app with a .env
 *
 * Prints no secret values. The .env files are git-ignored and are never committed.
 */

import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';

const SHARED_SOURCE = 'scs-app';
const CONFIG_RE = /^FIREBASE_WEBAPP_CONFIG='[\s\S]*?'$/m;
const DEBUG_RE = /^FIREBASE_APPCHECK_DEBUG_TOKEN=.*$/m;

const args = process.argv.slice(2);
const write = args.includes('--write');
const target = args.find(a => !a.startsWith('--'));
if (!target && !args.includes('--all')) {
  console.error('Usage: node scripts/use-shared-webapp.mjs <app>|--all [--write]');
  process.exit(1);
}

const envPath = app => `apps/${app}/.env`;
const appIdIn = configLine => /"appId"\s*:\s*"([^"]+)"/.exec(configLine)?.[1];

const source = readFileSync(envPath(SHARED_SOURCE), 'utf8');
const sharedConfig = CONFIG_RE.exec(source)?.[0];
const sharedDebug = DEBUG_RE.exec(source)?.[0];
if (!sharedConfig || !sharedDebug) {
  console.error(`${envPath(SHARED_SOURCE)} lacks FIREBASE_WEBAPP_CONFIG or FIREBASE_APPCHECK_DEBUG_TOKEN`);
  process.exit(1);
}
const sharedAppId = appIdIn(sharedConfig);

const apps = target ? [target] : readdirSync('apps').filter(a => a.endsWith('-app') && a !== SHARED_SOURCE && existsSync(envPath(a)));

let failed = 0;
for (const app of apps) {
  if (app === SHARED_SOURCE) {
    console.log(`${app}: is the shared app's source — nothing to do`);
    continue;
  }
  if (!existsSync(envPath(app))) {
    console.log(`${app}: ✗ ${envPath(app)} missing`);
    failed++;
    continue;
  }

  const env = readFileSync(envPath(app), 'utf8');
  const config = CONFIG_RE.exec(env)?.[0];
  if (!config) {
    console.log(`${app}: ✗ no FIREBASE_WEBAPP_CONFIG block`);
    failed++;
    continue;
  }

  const before = appIdIn(config);
  let next = env.replace(CONFIG_RE, () => sharedConfig);
  next = DEBUG_RE.test(next) ? next.replace(DEBUG_RE, () => sharedDebug) : `${next.trimEnd()}\n${sharedDebug}\n`;

  if (next === env) {
    console.log(`${app}: ✓ already on the shared web app`);
    continue;
  }
  console.log(`${app}: appId …${before?.slice(-12)} → …${sharedAppId?.slice(-12)}${write ? ' (written)' : ' (dry run)'}`);
  if (write) writeFileSync(envPath(app), next);
}

process.exit(failed === 0 ? 0 : 1);
