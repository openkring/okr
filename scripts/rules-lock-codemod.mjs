#!/usr/bin/env node
/**
 * The project write lock in the security rules (spec 1.228 §4.9, Plan E): every client write in firestore.rules,
 * storage.rules and storage-private.rules must end with `&& writesOpen()`, so that the doc `security/lock` stops all of them while it exists.
 * A new `allow` without it compiles, deploys and works, and is a hole only while the project is locked.
 *
 * Puts the lock on every write allow that lacks it (idempotent; reads and `if false` stay as they are, a mixed
 * `allow read, write` is split). The few exemptions, with reasons, are EXEMPT in rules-lock-codemod.logic.mjs.
 *
 * Usage: node scripts/rules-lock-codemod.mjs            write the files
 *        node scripts/rules-lock-codemod.mjs --check    change nothing, exit 1 on any finding (pnpm check-rules-lock)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RULES_SOURCE, stripRules } from './build-rules.logic.mjs';
import { applyLock, checkLock, countAllows, EXEMPT, MAX_SOURCE_BYTES, RULES_FILES, WARN_SOURCE_BYTES } from './rules-lock-codemod.logic.mjs';

const isCheck = process.argv.includes('--check');
let failed = false;

for (const file of RULES_FILES) {
  const path = fileURLToPath(new URL(`../${file}`, import.meta.url));
  const exempt = EXEMPT[file] ?? [];
  let src = readFileSync(path, 'utf8');
  if (!isCheck) {
    const locked = applyLock(src, exempt);
    if (locked !== src) writeFileSync(path, locked);
    src = locked;
  }
  const findings = checkLock(src, exempt);
  for (const f of findings) console.error(`${file}:${f.line}  ${f.message}`);
  const bytes = Buffer.byteLength(file === RULES_SOURCE ? stripRules(src) : src); // what is deployed (build-rules.mjs)
  if (bytes > MAX_SOURCE_BYTES) console.error(`${file}  ${bytes} bytes: Firebase refuses a ruleset above ${MAX_SOURCE_BYTES} bytes, simplify or merge rules`);
  else if (bytes > WARN_SOURCE_BYTES) console.warn(`${file}  ${bytes} bytes: above 80 % of the ${MAX_SOURCE_BYTES} bytes Firebase accepts`);
  if (findings.length > 0 || bytes > MAX_SOURCE_BYTES) failed = true;
  const n = countAllows(src, exempt);
  console.log(`${file}: ${n.locked} write allows with the lock, ${n.exempt} exempt, ${n.denied} always denied, ${bytes} of ${MAX_SOURCE_BYTES} bytes deployed`);
}

if (failed) {
  console.error('\nrules-lock: findings above. Run `node scripts/rules-lock-codemod.mjs`, or add an exemption with its reason.');
  process.exit(1);
}
console.log('rules-lock: OK');
