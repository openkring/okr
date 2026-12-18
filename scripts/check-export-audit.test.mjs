import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { findViolations, parseArgs } from './check-export-audit.logic.mjs';

const SCRIPT = fileURLToPath(new URL('./check-export-audit.mjs', import.meta.url));

test('parseArgs: counts top-level commas only', () => {
  const s = `f(a, [1, 2], { x: 1, y: 2 }, g(1, 2), 'a,b', \`t\${h(1, 2)},x\`)`;
  assert.equal(parseArgs(s, 2).argCount, 6);
  assert.equal(parseArgs('f()', 2).argCount, 0);
  assert.equal(parseArgs('f(a,\n b,\n)', 2).argCount, 2);
});

test('flags exportCsv without audit, names the line', () => {
  const v = findViolations(`const x = 1;\nawait exportCsv(rows, 'x.csv');\n`);
  assert.deepEqual(v.map((f) => f.line), [2]);
});

test('accepts exportCsv with audit at position 4', () => {
  assert.deepEqual(findViolations(`exportCsv(rows, 'x.csv', undefined, { feature: 'membership', pii: true });`), []);
});

test('exportCsv with sheet name but no audit is flagged', () => {
  assert.equal(findViolations(`exportCsv(t, fn, 'Sheet');`).length, 1);
});

test('audit positions of the other helpers', () => {
  assert.equal(findViolations(`downloadTextFile(x, 'a.xml');`).length, 1);
  assert.equal(findViolations(`downloadTextFile(x, 'a.xml', { feature: 'f', pii: false });`).length, 0);
  assert.equal(findViolations(`downloadZipFile(x, 'a');`).length, 1);
  assert.equal(findViolations(`downloadFilesAsZip(e, 'a.zip');`).length, 1);
  assert.equal(findViolations(`downloadFilesAsZip(e, 'a.zip', 200);`).length, 1);
  assert.equal(findViolations(`downloadFilesAsZip(e, 'a.zip', 200, { feature: 'f', pii: true });`).length, 0);
});

test('multi-line call with nested commas', () => {
  const src = `exportCsv(\n  buildExportTable(rows, [a, b]),\n  getExportFileName('x', 'csv'),\n  undefined,\n  { feature: 'f', pii: false },\n);`;
  assert.deepEqual(findViolations(src), []);
});

test('ignores method calls, declarations and comments', () => {
  assert.deepEqual(findViolations(`this.store.exportCsv();`), []);
  assert.deepEqual(findViolations(`async exportCsv(kind: K): Promise<void> {\n}`), []);
  assert.deepEqual(findViolations(`  exportCsv(kind: K) {\n}`), []);
  assert.deepEqual(findViolations(`// await exportCsv(a, 'b');`), []);
});

test('opt-out comment on the line above', () => {
  assert.deepEqual(findViolations(`// export-audit: none re-export wrapper\nreturn exportCsv(a, b);`), []);
  assert.equal(findViolations(`// export-audit: none x\n\nreturn exportCsv(a, b);`).length, 1);
});

function runOn(files) {
  const root = mkdtempSync(join(tmpdir(), 'export-audit-'));
  try {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    return spawnSync('node', [SCRIPT, '--root', root], { encoding: 'utf8' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('script: exit 1 and file:line for a call without audit', () => {
  const r = runOn({ 'libs/a/feature/src/lib/a.store.ts': `x();\nexportCsv(rows, 'x.csv');\n` });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /libs\/a\/feature\/src\/lib\/a\.store\.ts:2:/);
});

test('script: exit 0 with audit, and skips specs', () => {
  const r = runOn({
    'libs/a/feature/src/lib/a.store.ts': `exportCsv(rows, 'x.csv', undefined, { feature: 'membership', pii: true });\n`,
    'libs/a/feature/src/lib/a.spec.ts': `exportCsv(rows, 'x.csv');\n`,
  });
  assert.equal(r.status, 0);
});

test('a // inside a string before the call is no comment', () => {
  assert.equal(findViolations(`const u = 'https://x.y'; exportCsv(a, b);`).length, 1);
  assert.deepEqual(findViolations(`const u = 1; // exportCsv(a, b);`), []);
});
