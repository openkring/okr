#!/usr/bin/env node
/**
 * Writes libs/tenant/util/src/lib/feature-index.generated.ts from FEATURE_BLOCKS: the slim
 * runtime index (id, core, defaultAvailability, dependsOn, menu keys) that the app reads at
 * startup instead of the full catalogue.
 *
 *   node scripts/gen-feature-index.mjs           check only; exits 1 when the file is stale
 *   node scripts/gen-feature-index.mjs --write   (re)write it
 *   node scripts/gen-feature-index.mjs --hook    Claude Code PostToolUse hook (.claude/settings.json):
 *                                                rewrites it after an edit of feature-blocks.ts
 *
 * The drift check that also covers hand edits is feature-index.spec.ts (testlibs, release gate).
 */
import { createJiti } from 'jiti';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOK = process.argv.includes('--hook');
if (HOOK) {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  let file = '';
  try { const d = JSON.parse(input); file = d.tool_input?.file_path ?? d.tool_response?.filePath ?? ''; } catch { process.exit(0); }
  if (!file.endsWith('libs/tenant/util/src/lib/feature-blocks.ts')) process.exit(0);
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIB = path.join(ROOT, 'libs/tenant/util/src/lib');
const OUT = path.join(LIB, 'feature-index.generated.ts');

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { FEATURE_BLOCKS } = await jiti.import(path.join(LIB, 'feature-blocks.ts'));
const { deriveFeatureIndex, renderFeatureIndex } = await jiti.import(path.join(LIB, 'feature-index.util.ts'));

const next = renderFeatureIndex(deriveFeatureIndex(FEATURE_BLOCKS));
let current = '';
try { current = readFileSync(OUT, 'utf8'); } catch { /* first run */ }

if (HOOK) {
  if (current !== next) {
    writeFileSync(OUT, next);
    console.error('feature-index: feature-blocks.ts changed, so feature-index.generated.ts was rewritten — commit it with the catalogue change.');
    process.exit(2);
  }
} else if (process.argv.includes('--write')) {
  if (current === next) console.log('feature-index: up to date');
  else { writeFileSync(OUT, next); console.log(`feature-index: written — ${FEATURE_BLOCKS.length} blocks`); }
} else if (current !== next) {
  console.error('feature-index: stale — run `pnpm feature-index:write` and commit feature-index.generated.ts');
  process.exit(1);
} else {
  console.log('feature-index: ok');
}
