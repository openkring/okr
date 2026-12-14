// The yearly update (spec 2026-12-14-system-city-locations §11.3): compares the places already stored with the rows
// built from the fresh sources and lists what to change. Pure: no I/O. Everything is keyed by okey, never by array
// position, so input order does not matter. Nothing is ever deleted: a place that disappears without an explanation
// is an `orphan` for review.
//
// Change = { change: 'create', row }
//        | { change: 'rename', okey, name, oldName }
//        | { change: 'reparent', okey, parentKey, oldParentKey }
//        | { change: 'renumber', okey, newOkey, bfsNr }          (BFS renumbering: same place, new number)
//        | { change: 'toLocality', okey, type: 'locality', parentKey, bfsNr }  (merged municipality: same okey, keeps bfsNr)
//        | { change: 'orphan', okey }

const MUNICIPALITY = /^ch-(\d+)$/;
const RANK = ['renumber', 'rename', 'reparent', 'toLocality', 'create', 'orphan'];

const bfsOf = (row) => row.properties?.find((p) => p.key === 'bfsNr')?.value;

/**
 * @param {import('./build.logic.mjs').SharedRow[]} oldRows  the places stored now
 * @param {import('./build.logic.mjs').SharedRow[]} newRows  the rows built from the fresh sources
 * @param {{ oldBfsNr: number, newBfsNr: number }[]} mutations  parseBfsMutations (absorbed municipalities)
 * @param {{ oldBfsNr: number, newBfsNr: number }[]} [renumberings]  parseBfsRenumberings
 */
export function planYearlyUpdate(oldRows, newRows, mutations, renumberings = []) {
  const newBy = new Map(newRows.map((r) => [r.okey, r]));
  const oldBy = new Map(oldRows.map((r) => [r.okey, r]));

  const renumber = new Map(renumberings.filter((r) => r.oldBfsNr !== r.newBfsNr).map((r) => [r.oldBfsNr, r.newBfsNr]));
  const merged = new Map(mutations.filter((m) => m.oldBfsNr !== m.newBfsNr).map((m) => [m.oldBfsNr, m.newBfsNr]));

  /** Follows renumberings to today's number; only where the old number is gone and the new one exists. */
  const current = (nr) => {
    const seen = new Set();
    let cur = nr;
    while (renumber.has(cur) && !seen.has(cur) && !newBy.has(`ch-${cur}`)) {
      seen.add(cur);
      cur = renumber.get(cur);
    }
    return cur;
  };

  /** The okey of the current municipality an absorbed one ends up in, or undefined. */
  const absorbedInto = (nr) => {
    const seen = new Set();
    let cur = nr;
    while (!seen.has(cur) && merged.has(cur)) {
      seen.add(cur);
      cur = current(merged.get(cur));
      if (newBy.has(`ch-${cur}`)) return `ch-${cur}`;
    }
    return undefined;
  };

  const changes = [];
  const matchedNew = new Set();
  const absorbed = []; // { nr, parentKey }

  const compare = (o, n) => {
    if (o.name !== n.name) changes.push({ change: 'rename', okey: o.okey, name: n.name, oldName: o.name });
    if (o.parentKey !== n.parentKey) changes.push({ change: 'reparent', okey: o.okey, parentKey: n.parentKey, oldParentKey: o.parentKey });
  };

  for (const o of oldRows) {
    const m = MUNICIPALITY.exec(o.okey);
    if (newBy.has(o.okey)) {
      matchedNew.add(o.okey);
      compare(o, newBy.get(o.okey));
      continue;
    }
    if (m) {
      const nr = Number(m[1]);
      const now = current(nr);
      if (now !== nr && newBy.has(`ch-${now}`) && !oldBy.has(`ch-${now}`)) {
        const n = newBy.get(`ch-${now}`);
        matchedNew.add(n.okey);
        changes.push({ change: 'renumber', okey: o.okey, newOkey: n.okey, bfsNr: String(now) });
        compare(o, n);
        continue;
      }
      const into = absorbedInto(nr);
      if (into) {
        changes.push({ change: 'toLocality', okey: o.okey, type: 'locality', parentKey: into, bfsNr: bfsOf(o) ?? String(nr) });
        absorbed.push({ nr: String(nr), parentKey: into });
        continue;
      }
    }
    changes.push({ change: 'orphan', okey: o.okey });
  }

  for (const n of newRows) {
    if (matchedNew.has(n.okey) || oldBy.has(n.okey)) continue;
    // the fresh sources list an absorbed municipality as a locality under a new okey; it already exists under its old one
    if (n.type === 'locality' && absorbed.some((a) => a.nr === bfsOf(n) && a.parentKey === n.parentKey)) continue;
    changes.push({ change: 'create', row: n });
  }

  return changes
    .map((c, i) => ({ c, i }))
    .sort((a, b) => RANK.indexOf(a.c.change) - RANK.indexOf(b.c.change) || a.i - b.i)
    .map(({ c }) => c);
}
