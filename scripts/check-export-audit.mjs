#!/usr/bin/env node
/**
 * Guards spec 1.228 (security event detection): every client export — exportCsv, downloadTextFile,
 * downloadZipFile, downloadFilesAsZip — must pass the `audit` argument ({ feature, pii, rows? }) so the export
 * reaches the activity audit. A call without it compiles and works, and is silently invisible to the detection.
 *
 * Scans .ts under libs/ and apps/<app>/src (no node_modules, dist, *.spec.ts, no download.util.ts that defines
 * the helpers). A call that is no export (e.g. a re-export wrapper) takes the comment
 * `// export-audit: none <reason>` on the line above.
 *
 * Usage: node scripts/check-export-audit.mjs [--root <dir>]   (exit 1 on any finding)
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findViolations } from './check-export-audit.logic.mjs';

const args = process.argv.slice(2);
const rootIdx = args.indexOf('--root');
const root = rootIdx >= 0 ? args[rootIdx + 1] : fileURLToPath(new URL('..', import.meta.url));

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '.angular', '.nx']);
const HELPER_DEFINITIONS = new Set(['libs/shared/util-angular/src/lib/download.util.ts']);

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) yield* walk(full);
    else if (name.endsWith('.ts') && !name.endsWith('.spec.ts') && !name.endsWith('.d.ts')) yield full;
  }
}

const roots = [join(root, 'libs')];
const appsDir = join(root, 'apps');
if (existsSync(appsDir)) {
  for (const app of readdirSync(appsDir)) {
    const src = join(appsDir, app, 'src');
    if (existsSync(src)) roots.push(src);
  }
}

const findings = [];
for (const r of roots) {
  if (!existsSync(r)) continue;
  for (const file of walk(r)) {
    const rel = relative(root, file);
    if (HELPER_DEFINITIONS.has(rel)) continue;
    const text = readFileSync(file, 'utf8');
    if (!/exportCsv|downloadTextFile|downloadZipFile|downloadFilesAsZip/.test(text)) continue;
    for (const v of findViolations(text)) findings.push(`${rel}:${v.line}: ${v.name} without audit — ${v.text}`);
  }
}

if (findings.length) {
  console.error('check-export-audit: export without the audit argument (spec 1.228) — pass { feature, pii, rows? },');
  console.error('or mark a non-export call with `// export-audit: none <reason>` on the line above:');
  for (const f of findings) console.error(`  ${f}`);
  process.exit(1);
}
console.log('check-export-audit: ok');
