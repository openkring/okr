// scripts/lib/bundle-roots.mjs — the roots of the dashboard's static closure, shared by
// scripts/bundle-closure.mjs, scripts/perf-budget.mjs and scripts/check-lazy-imports.mjs.
//
// The first load of an app is main-*.js + the PageDispatcher chunk + dashboard.page-*.js.
// DashboardPage is reached only through PageDispatcher (@okr/cms-page-feature), whose chunk
// `import()`s dashboard.page-*.js and always loads before it. Taking only main + dashboard as
// roots left that chunk out, so the measured closure jumped whenever the chunk optimizer moved
// a barrel between the dispatcher chunk and a chunk the dashboard imports statically
// (bka-app v7.67.2: +62 KB in the gate for an unchanged real first load).
import fs from 'node:fs';
import path from 'node:path';

const DASHBOARD = /^dashboard\.page-.*\.js$/;
const MAIN = /^main-.*\.js$/;

/** Files among `files` (with their sources from `read`) that dynamically import `target`. */
export function dynamicImportersOf(target, files, read) {
  const esc = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // esbuild/rolldown emit import(`./x.js`), import("./x.js") or import('./x.js')
  const re = new RegExp('import\\(\\s*[`"\']\\./' + esc + '[`"\']\\s*\\)');
  return files.filter((f) => f !== target && re.test(read(f)));
}

/**
 * Pure: picks the roots from a list of .js file names.
 * Returns { roots, error } — error is set when a root is missing (the closure would silently shrink).
 */
export function pickRoots(files, read) {
  const js = files.filter((f) => f.endsWith('.js'));
  const main = js.filter((f) => MAIN.test(f));
  const dashboard = js.filter((f) => DASHBOARD.test(f));
  if (!main.length) return { roots: [], error: 'no main-*.js root found' };
  if (!dashboard.length) return { roots: [], error: 'no dashboard.page-*.js root found' };
  const dispatcher = [...new Set(dashboard.flatMap((d) => dynamicImportersOf(d, js, read)))];
  if (!dispatcher.length) return { roots: [], error: 'no chunk import()s dashboard.page-*.js (the PageDispatcher chunk)' };
  return { roots: [...new Set([...main, ...dashboard, ...dispatcher])], error: undefined };
}

/** Roots of the static closure in a built app dir (dist/apps/<app>/browser). */
export function closureRoots(dir) {
  const cache = new Map();
  const read = (f) => {
    if (!cache.has(f)) cache.set(f, fs.readFileSync(path.join(dir, f), 'utf8'));
    return cache.get(f);
  };
  return pickRoots(fs.readdirSync(dir), read);
}

/**
 * Static import closure of `roots`. Edges are `from"./x.js"`, `import"./x.js"` and
 * `export*from"./x.js"`; `import("./x.js")` is NOT one. `read` returns undefined for a missing file.
 * Returns the files and, per file, the one that pulled it in.
 */
export function staticClosure(roots, read) {
  const RE = /(?:from|import|export\s*\*\s*from)\s*["'](\.\/[^"']+\.js)["']/g;
  const parent = new Map(), seen = new Set(roots), files = [];
  const queue = [...roots];
  while (queue.length) {
    const f = queue.shift();
    const src = read(f);
    if (src === undefined) continue;
    files.push(f);
    for (const m of src.matchAll(RE)) {
      const t = m[1].slice(2);
      if (!seen.has(t)) { seen.add(t); parent.set(t, f); queue.push(t); }
    }
  }
  return { files, parent };
}
