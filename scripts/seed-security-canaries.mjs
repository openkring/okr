#!/usr/bin/env node
/**
 * Creates the decoys of rule W9 (spec 1.228 §4.9): one person, one bill and one file in the default bucket that no app
 * list shows and nothing ever changes. Then prints the value of the secret SECURITY_CANARIES; it never writes the secret.
 *
 *   node scripts/seed-security-canaries.mjs --dry-run   # offline: shows what would be created, with example ids
 *   node scripts/seed-security-canaries.mjs             # asks, creates the decoys, prints the JSON and the command
 *   node scripts/seed-security-canaries.mjs --again     # a new set although there is one already
 *
 * ORDER: decoys first, then the secret, then pnpm run deploy:functions. Once the functions know the ids, ANY change of a
 * decoy raises W9 and locks the project for everybody, yours included. Creating a second set is harmless until then.
 * A run that finds decoys prints their ids and creates nothing, so it also answers «what was the JSON?».
 *
 * Requires: gcloud auth application-default login.
 */
import { createInterface } from 'node:readline/promises';

import { BILLS, OBJECT_PREFIX, PERSONS, buildDecoys, findExisting, parseArgs, secretJson } from './seed-security-canaries.logic.mjs';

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

// Swiss local time, like every StoreDateTime
const now = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Zurich' }).replace(/\D/g, '');
const decoys = buildDecoys(now);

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
const answer = await Promise.race([rl.question('\nLook for existing decoys and, if there are none, create these? [y/N] '), closed]);
rl.close();
if (answer.trim().toLowerCase() !== 'y') { console.log('\nNothing was written.'); process.exit(1); }

const { initializeApp } = await import('firebase-admin/app');
const { getFirestore } = await import('firebase-admin/firestore');
const { getStorage } = await import('firebase-admin/storage');
initializeApp({ projectId: PROJECT, storageBucket: BUCKET });
const db = getFirestore();
const bucket = getStorage().bucket();

const systemDocs = async (col) => (await db.collection(col).where('tenants', 'array-contains', 'system').get()).docs.map((s) => ({ id: s.id, data: s.data() }));
const existing = {
  docs: [...findExisting(await systemDocs(PERSONS)), ...findExisting(await systemDocs(BILLS))],
  objects: (await bucket.getFiles({ prefix: OBJECT_PREFIX }))[0].map((f) => f.name),
};
const found = existing.docs.length + existing.objects.length;
if (found && !cli.again) {
  console.log(`\nThere are decoys already (${existing.docs.length} records, ${existing.objects.length} files). Nothing was written.`);
  if (existing.docs.length < 2 || !existing.objects.length) console.log('The set is not complete (an earlier run stopped). Run again with --again for a full set; the old ones stay valid.');
  printSecret(existing);
  process.exit(0);
}

// create / ifGenerationMatch 0: neither can overwrite something that is there
const ids = { docs: [...existing.docs], objects: [...existing.objects] };
try {
  for (const d of decoys.docs) { await db.collection(d.collection).doc(d.id).create(d.data); ids.docs.push(d.id); console.log(`created ${d.collection}/${d.id}`); }
  await bucket.file(decoys.object.name).save(decoys.object.body, {
    resumable: false, contentType: decoys.object.contentType, preconditionOpts: { ifGenerationMatch: 0 },
  });
  ids.objects.push(decoys.object.name);
  console.log(`created gs://${BUCKET}/${decoys.object.name}`);
} catch (e) {
  console.error(`\n✖ Stopped: ${e.message}\nWhat was created stays and is found by the next run. Run again with --again for a full set.`);
  process.exit(1);
}
printSecret(ids); // old and new together: a decoy that is left out would no longer be watched
process.exit(0);
