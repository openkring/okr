// scripts/lib/ngsw-manifest.mjs — regenerate a built app's ngsw.json, shared by
// scripts/stamp-ngsw-worker.mjs and scripts/sentry-sourcemaps.mjs.
//
// WHY the start scripts move to the prefetch group: scs-app lists its JS files as `installMode: lazy,
// updateMode: prefetch`, to keep ~11 MB of chunks out of Safari's cache (the other apps prefetch all
// of /*.js, so for them nothing moves). For a lazy group the worker fetches a file during an
// update only when the SAME URL was cached before — and a chunk that changed has a new hashed URL.
// So «update ready» was announced with none of the changed code downloaded, and the tap on
// «update» then fetched the whole start (~200 files, 1.3 MB gzip) before the app could appear:
// very slow on an iPhone PWA (2026-12-16). In the prefetch group the files are downloaded in the
// background before the update is offered; unchanged ones are copied from the old cache. Everything
// that is not part of the start stays lazy. The chunk names exist only after the build, hence here
// and not in ngsw-config.json.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { closureRoots, staticClosure } from './bundle-roots.mjs';

const SHELL = 'app-shell';

/** Pure: returns `manifest` with `files` listed in the app-shell group and in no other group. */
export function prefetchFiles(manifest, files) {
  const shell = manifest.assetGroups?.find((g) => g.name === SHELL);
  if (!shell || shell.installMode !== 'prefetch') throw new Error(`ngsw.json has no prefetch group '${SHELL}'`);
  const urls = files.map((f) => `/${f}`);
  const unknown = urls.filter((u) => !(u in manifest.hashTable));
  if (unknown.length) throw new Error(`not in the ngsw.json hashTable: ${unknown.slice(0, 5).join(', ')}`);
  const moved = new Set(urls);
  return {
    ...manifest,
    assetGroups: manifest.assetGroups.map((g) => {
      const rest = g.urls.filter((u) => !moved.has(u));
      return { ...g, urls: g === shell ? [...rest, ...urls] : rest };
    }),
  };
}

/** Re-hash the files in `dir` into ngsw.json, then put the start scripts into the prefetch group. */
export function regenerateNgswManifest(repoRoot, app, dir) {
  // The `ngsw-config` bin joins both path args onto process.cwd(), so they must be cwd-relative.
  const cwd = process.cwd();
  execFileSync('npx', ['ngsw-config', relative(cwd, dir), relative(cwd, join(repoRoot, 'apps', app, 'ngsw-config.json')), '/'], {
    stdio: 'inherit',
  });
  const { roots, error } = closureRoots(dir);
  if (error) throw new Error(`ngsw.json for ${app}: ${error}`);
  const { files } = staticClosure(roots, (f) => {
    const p = join(dir, f);
    return existsSync(p) ? readFileSync(p, 'utf8') : undefined;
  });
  const path = join(dir, 'ngsw.json');
  writeFileSync(path, JSON.stringify(prefetchFiles(JSON.parse(readFileSync(path, 'utf8')), files), null, 2));
  console.log(`  regenerated ngsw.json — ${files.length} start scripts are prefetched with an update`);
}
