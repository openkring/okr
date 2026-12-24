#!/usr/bin/env node
/**
 * Writes every tenant app's logo to apps/kring-app/src/assets/tenant-logos/<tenantId>.webp.
 *
 * The portal's start screen (kring-app index.html) shows the logo of the tenant that is being opened. It is on
 * screen before any code or network, so the logos ship in the app. The source is the `logo-master.png` that
 * `pnpm logo:gen` uploads. Run this after a tenant is added or its logo changes, and commit the result in
 * kring-app; a tenant without a file shows the Kring logo.
 *
 *   pnpm tenant-logos
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');
const OUT = join(ROOT, 'apps/kring-app/src/assets/tenant-logos');
const SIZE = 432; // 144 px at 3x
const checkedOut = (dir) => existsSync(join(ROOT, 'apps', dir, 'src/index.html')); // else an empty submodule folder
// kring's own logo is already inline in index.html
const tenants = readdirSync(join(ROOT, 'apps'))
  .filter((d) => d.endsWith('-app') && d !== 'kring-app' && checkedOut(d))
  .map((d) => d.replace(/-app$/, ''));

if (!checkedOut('kring-app')) {
  console.error('tenant-logos: apps/kring-app is not checked out.');
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });
const results = await Promise.all(tenants.map(async (tenant) => {
  // the empty `auto=` keeps imgix from choosing another format (see the logo skill)
  const url = `https://bkaiser.imgix.net/tenant/${tenant}/logo/logo-master.png?w=${SIZE}&h=${SIZE}&fit=max&fm=webp&auto=`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !type.startsWith('image/webp')) throw new Error(`${res.status} ${type}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    writeFileSync(join(OUT, `${tenant}.webp`), bytes);
    console.log(`  ${tenant.padEnd(12)} ${bytes.length} B`);
    return true;
  } catch (error) {
    console.error(`  ${tenant.padEnd(12)} FAILED: ${error.message}`);
    return false;
  }
}));
if (results.includes(false)) process.exit(1);
console.log(`tenant-logos: ${tenants.length} logos → apps/kring-app/src/assets/tenant-logos`);
