// The yearly update (spec 2026-12-14-system-city-locations §11.3): compares the places already stored with the rows
// built from the fresh sources and lists what to change. Pure: no I/O. An okey is stable forever (§6.1): stored places
// are matched to fresh rows by their identity (`bfsNr` property, former `bfsNr` + parent, folded name), never by okey
// alone and never by array position, and every change names the STORED okey. Nothing is ever deleted: a place that
// disappears without an explanation is an `orphan` for review.
//
// Change = { change: 'create', row }                       (row.parentKey already speaks stored okeys)
//        | { change: 'rename', okey, name, oldName }
//        | { change: 'reparent', okey, parentKey, oldParentKey }
//        | { change: 'renumber', okey, bfsNr }              (BFS renumbering: same place, same okey, new `bfsNr`)
//        | { change: 'toLocality', okey, type: 'locality', parentKey, bfsNr }  (merged municipality: same okey, keeps bfsNr)
//        | { change: 'orphan', okey }
// `applyYearlyChanges` shows what applying them does to stored rows; a second run must then give no change.
import { fold } from './build.logic.mjs';

const RANK = ['renumber', 'create', 'rename', 'toLocality', 'reparent', 'orphan'];

const bfsOf = (row) => row.properties?.find((p) => p.key === 'bfsNr')?.value;

/**
 * @param {import('./build.logic.mjs').SharedRow[]} oldRows  the places stored now
 * @param {import('./build.logic.mjs').SharedRow[]} newRows  the rows built from the fresh sources
 * @param {{ oldBfsNr: number, newBfsNr: number }[]} mutations  parseBfsMutations (absorbed municipalities)
 * @param {{ oldBfsNr: number, newBfsNr: number }[]} [renumberings]  parseBfsRenumberings
 */
export function planYearlyUpdate(oldRows, newRows, mutations, renumberings = []) {
  const oldBy = new Map(oldRows.map((r) => [r.okey, r]));
  const freshCity = new Map(); // bfsNr -> fresh city row
  for (const n of newRows) if (n.type === 'city' && bfsOf(n)) freshCity.set(bfsOf(n), n);

  const renumber = new Map(renumberings.filter((r) => r.oldBfsNr !== r.newBfsNr).map((r) => [String(r.oldBfsNr), String(r.newBfsNr)]));
  const merged = new Map(mutations.filter((m) => m.oldBfsNr !== m.newBfsNr).map((m) => [String(m.oldBfsNr), String(m.newBfsNr)]));

  const canon = new Map(); // fresh okey -> stored okey
  const claimedOld = new Set();
  const claim = (n, o) => { canon.set(n.okey, o.okey); claimedOld.add(o.okey); };
  const pk = (freshOkey) => canon.get(freshOkey) ?? freshOkey; // a parent that is created keeps its own okey

  const changes = [];
  const compare = (o, n) => {
    if (o.name !== n.name) changes.push({ change: 'rename', okey: o.okey, name: n.name, oldName: o.name });
    const parent = pk(n.parentKey);
    if (o.parentKey !== parent) changes.push({ change: 'reparent', okey: o.okey, parentKey: parent, oldParentKey: o.parentKey });
  };
  const claimedNew = new Set();
  const pairs = []; // [stored, fresh], compared once every parent is mapped
  const match = (n, o) => { claim(n, o); claimedNew.add(n.okey); pairs.push([o, n]); };

  // 1. municipalities by bfsNr; every other row by okey
  const storedCity = new Map();
  for (const o of oldRows) if (o.type === 'city' && bfsOf(o)) storedCity.set(bfsOf(o), o);
  for (const n of newRows) {
    if (n.type === 'city' && bfsOf(n) && storedCity.has(bfsOf(n))) { match(n, storedCity.get(bfsOf(n))); continue; }
    const o = oldBy.get(n.okey);
    if (o && !claimedOld.has(o.okey) && o.type === n.type && !(n.type === 'city' && bfsOf(o) && bfsOf(n) && bfsOf(o) !== bfsOf(n))) match(n, o);
  }

  // 2. a renumbered municipality keeps its okey and gets the new bfsNr
  const current = (nr) => {
    const seen = new Set();
    let cur = nr;
    while (renumber.has(cur) && !seen.has(cur) && !freshCity.has(cur)) { seen.add(cur); cur = renumber.get(cur); }
    return cur;
  };
  for (const o of oldRows) {
    if (o.type !== 'city' || claimedOld.has(o.okey) || !bfsOf(o)) continue;
    const now = current(bfsOf(o));
    const n = freshCity.get(now);
    if (n && now !== bfsOf(o) && !claimedNew.has(n.okey)) {
      match(n, o);
      changes.push({ change: 'renumber', okey: o.okey, bfsNr: now });
    }
  }

  // 3. an absorbed municipality becomes a locality of the final one (same okey, keeps its bfsNr)
  const absorbedInto = (nr) => {
    const seen = new Set();
    let cur = nr;
    while (!seen.has(cur) && merged.has(cur)) {
      seen.add(cur);
      cur = current(merged.get(cur));
      if (freshCity.has(cur)) return freshCity.get(cur);
    }
    return undefined;
  };
  const toLocalities = [];
  for (const o of oldRows) {
    if (o.type !== 'city' || claimedOld.has(o.okey) || !bfsOf(o)) continue;
    const into = absorbedInto(bfsOf(o));
    if (!into) continue;
    claimedOld.add(o.okey);
    toLocalities.push({ o, into });
  }
  for (const { o, into } of toLocalities) {
    changes.push({ change: 'toLocality', okey: o.okey, type: 'locality', parentKey: pk(into.okey), bfsNr: bfsOf(o) });
    // the fresh sources already list it as a locality of the final municipality: same place, kept under its old okey
    const fresh = newRows.find((n) => n.type === 'locality' && !claimedNew.has(n.okey) && bfsOf(n) === bfsOf(o) && n.parentKey === into.okey);
    if (fresh) {
      claimedNew.add(fresh.okey);
      canon.set(fresh.okey, o.okey);
      if (fresh.name !== o.name) changes.push({ change: 'rename', okey: o.okey, name: fresh.name, oldName: o.name });
    }
  }

  // 4. localities: same former bfsNr + parent (this covers a stored toLocality), else folded name + parent, else
  //    across parents when the parent merged (folded name, former bfsNr when both have one): reparent, never create + orphan
  const freeNew = () => newRows.filter((n) => n.type === 'locality' && !claimedNew.has(n.okey));
  const freeOld = () => oldRows.filter((o) => o.type === 'locality' && !claimedOld.has(o.okey));
  const sameBfs = (a, b) => !bfsOf(a) || !bfsOf(b) || bfsOf(a) === bfsOf(b);
  const mergedParents = new Set(toLocalities.map((t) => t.o.okey)); // localities of an absorbed municipality move up
  const passes = [
    (o, n) => bfsOf(o) && bfsOf(o) === bfsOf(n) && pk(n.parentKey) === o.parentKey,
    (o, n) => fold(o.name) === fold(n.name) && sameBfs(o, n) && pk(n.parentKey) === o.parentKey,
    (o, n) => mergedParents.has(o.parentKey) && fold(o.name) === fold(n.name) && sameBfs(o, n),
  ];
  for (const test of passes) {
    for (const o of freeOld()) {
      const hits = freeNew().filter((n) => test(o, n));
      if (hits.length !== 1) continue;
      match(hits[0], o);
    }
  }

  // 5. names and parents of everything matched, then what has no counterpart
  for (const [o, n] of pairs) compare(o, n);
  for (const n of newRows) {
    if (claimedNew.has(n.okey)) continue;
    changes.push({ change: 'create', row: { ...n, parentKey: pk(n.parentKey) } });
  }
  for (const o of oldRows) if (!claimedOld.has(o.okey)) changes.push({ change: 'orphan', okey: o.okey });

  return changes
    .map((c, i) => ({ c, i }))
    .sort((a, b) => RANK.indexOf(a.c.change) - RANK.indexOf(b.c.change) || a.i - b.i)
    .map(({ c }) => c);
}

/** The stored rows after the changes are applied (a second `planYearlyUpdate` on the result must give no change). */
export function applyYearlyChanges(oldRows, changes) {
  const rows = new Map(oldRows.map((r) => [r.okey, { ...r, properties: [...(r.properties ?? [])] }]));
  for (const c of changes) {
    if (c.change === 'create') { rows.set(c.row.okey, { ...c.row, properties: [...(c.row.properties ?? [])] }); continue; }
    const r = rows.get(c.okey);
    if (!r) continue;
    if (c.change === 'rename') r.name = c.name;
    else if (c.change === 'reparent') r.parentKey = c.parentKey;
    else if (c.change === 'toLocality') { r.type = c.type; r.parentKey = c.parentKey; }
    else if (c.change === 'renumber') r.properties = [...r.properties.filter((p) => p.key !== 'bfsNr'), { key: 'bfsNr', value: c.bfsNr }];
  }
  return [...rows.values()];
}
