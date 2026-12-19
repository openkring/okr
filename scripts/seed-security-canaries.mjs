#!/usr/bin/env node
/**
 * Creates the decoys of rule W9 (spec 1.228 §4.9): one person, one bill and one file in the default bucket that no app
 * list shows and nothing ever changes. Then prints the value of the secret SECURITY_CANARIES; it never writes the secret.
 *
 *   node scripts/seed-security-canaries.mjs --dry-run   # offline: shows what would be created, with example ids
 *   node scripts/seed-security-canaries.mjs             # asks, creates what is missing, prints the JSON and the command
 *
 * The names, the note and the path come from the git-ignored apps/functions/.env.security (SECURITY_DECOY_*; this checkout,
 * else the main one). What is missing there is made up and added to it. Better: write words of your own club life there
 * first. The path looks like tenant/<folder>/<file>.pdf, without umlauts, and <folder> must NOT be an existing tenant: there
 * members or our own jobs could touch the file and so lock the project. Keep the file: a later run finds the decoys by these texts and then only prints the JSON again.
 *
 * ORDER: decoys first, then the secret, then pnpm run deploy:functions. Once the functions know the ids, ANY change of a
 * decoy raises W9 and locks the project for everybody, yours included.
 *
 * Requires: gcloud auth application-default login.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

import { findSecurityEnv } from './deploy-functions.logic.mjs';
import { buildDecoys, decoyPathProblem, decoyValues, findExisting, parseArgs, secretJson } from './seed-security-canaries.logic.mjs';

const PROJECT = 'bkaiser-org';
const BUCKET = 'bkaiser-org.appspot.com';

const cli = parseArgs(process.argv.slice(2));
if (cli.error) { console.error(cli.error); process.exit(2); }

function printSecret(ids, example = false) {
  console.log(`\nThe value of the secret${example ? ' (example ids, a real run makes new ones)' : ''}:\n`);
  console.log(secretJson(ids));
  console.log(`\nSet it with this command and paste the line above when it asks. Do not save it in a file of this repository: it is public.\n`);
  console.log(`  firebase functions:secrets:set SECURITY_CANARIES --project ${PROJECT}\n`);
  console.log('Then: pnpm run deploy:functions   (the functions read the new value only after a deploy)\n');
  console.log('WARNING: from then on, changing or deleting a decoy raises W9 and locks the project for everybody.');
  console.log('Reading the two records or the file raises nothing; any read of the canary bucket raises W9.');
}

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
function envFile() {
  const forced = process.env.SECURITY_ENV_FILE;
  if (forced) return { file: forced, note: existsSync(forced) ? `Security values from ${forced}` : `${forced} does not exist yet.` };
  return findSecurityEnv(repoRoot, resolve(repoRoot, execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: repoRoot, encoding: 'utf8' }).trim()), existsSync);
}
const { file, note } = envFile();
const text = existsSync(file) ? readFileSync(file, 'utf8') : null;
console.log(note);
// the tenants with an app in this checkout; a real run asks the project for all of them before it writes
const tenants = readdirSync(join(repoRoot, 'apps')).filter((d) => d.endsWith('-app')).map((d) => d.slice(0, -'-app'.length));
let checked;
try { checked = decoyValues(text, tenants); } catch (e) { console.error(`\n✖ ${e.message}`); process.exit(2); }
const { values, added } = checked;
if (added) console.log(`\nNot in the file yet, made up now. A yes below adds them to ${file}; a no lets you write your own first:\n\n${added.replace(/^(?=.)/gm, '  ')}`);

// Swiss local time, like every StoreDateTime
const now = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Zurich' }).replace(/\D/g, '');
const decoys = buildDecoys(now, values);

console.log('Creates in project bkaiser-org:');
for (const d of decoys.docs) console.log(`\n  ${d.collection}/${d.id}\n${JSON.stringify(d.data, null, 2).replace(/^/gm, '    ')}`);
console.log(`\n  gs://${BUCKET}/${decoys.object.name}  (${decoys.object.contentType}, ${decoys.object.body.length} bytes)`);

if (cli.dryRun) {
  printSecret({ docs: decoys.docs.map((d) => d.id), objects: [decoys.object.name] }, true);
  console.log('\nDry run: nothing was written. Existing decoys were not looked for.');
  process.exit(0);
}

const rl = createInterface({ input: process.stdin, output: process.stdout });
const closed = new Promise((resolve) => rl.once('close', () => resolve('')));
const answer = await Promise.race([rl.question('\nLook for existing decoys and create what is missing? [y/N] '), closed]);
rl.close();
if (answer.trim().toLowerCase() !== 'y') { console.log('\nNothing was written.'); process.exit(1); }

const { initializeApp } = await import('firebase-admin/app');
const { getFirestore } = await import('firebase-admin/firestore');
const { getStorage } = await import('firebase-admin/storage');
initializeApp({ projectId: PROJECT, storageBucket: BUCKET });
const db = getFirestore();

try {
  const live = (await db.collection('app-config').listDocuments()).map((d) => d.id.toLowerCase());
  const problem = live.length ? decoyPathProblem(values.SECURITY_DECOY_OBJECT, live) : 'no tenant was found in app-config, so the path cannot be checked';
  if (problem) throw new Error(`SECURITY_DECOY_OBJECT ${values.SECURITY_DECOY_OBJECT}: ${problem}`);
} catch (e) { console.error(`\n✖ Stopped, nothing was written: ${e.message}`); process.exit(1); }

if (added) appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}${added}`); // before the first decoy: a later run needs them to find it

// create / ifGenerationMatch 0: neither can overwrite something that is there
const ids = { docs: [], objects: [decoys.object.name] };
try {
  for (const d of decoys.docs) {
    const system = await db.collection(d.collection).where('tenants', 'array-contains', 'system').get();
    const there = findExisting(d.collection, system.docs.map((s) => ({ id: s.id, data: s.data() })), values);
    if (!there) await db.collection(d.collection).doc(d.id).create(d.data);
    ids.docs.push(there ?? d.id);
    console.log(`${there ? 'exists ' : 'created'} ${d.collection}/${there ?? d.id}`);
  }
  const object = getStorage().bucket().file(decoys.object.name);
  const [there] = await object.exists();
  if (!there) await object.save(decoys.object.body, { resumable: false, contentType: decoys.object.contentType, preconditionOpts: { ifGenerationMatch: 0 } });
  console.log(`${there ? 'exists ' : 'created'} gs://${BUCKET}/${decoys.object.name}`);
} catch (e) {
  console.error(`\n✖ Stopped: ${e.message}\nWhat was created stays. Run the script again: it creates only what is missing.`);
  process.exit(1);
}
printSecret(ids);
process.exit(0);
