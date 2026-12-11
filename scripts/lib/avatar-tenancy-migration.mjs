// Pure planner of the avatar tenancy migration (planning/specs/2026-12-11-avatar-tenancy-spec.md §7).
// Runner: scripts/migrate-avatar-tenancy.mjs. Idempotent: planning on the applied plan plans nothing (M1–M6).
//
// planAvatarMigration({ avatars: [{ id, tenants, storagePath, ...rest }], persons: Map<okey, string[]> })
//   → { steps: { M1..M6: Op[], M7: string[] }, report: { unknownShape, noStoragePath, unexpectedPath,
//        personSystemFiltered, personNoTenants, bareTenantOwned, allArchived } }
//   allArchived: `<type>.<okey>` without a bare doc whose overrides are all archived — nothing is promoted
// Op = { kind: 'set' | 'create' | 'delete' | 'copyObject', id, data?, from?, to? }
import { avatarDoc } from './avatar-doc.mjs';

const TYPES = new Set(['person', 'org', 'group', 'location', 'responsibility', 'resource']);
const SHARED = new Set(['org', 'location']);

/** `<type>.<okey>` → bare; `<tid>.<type>.<okey>` → tenant; anything else unknown. Okeys may contain '.'. */
export function parseAvatarId(id) {
  const seg = id.split('.');
  if (seg.length >= 2 && TYPES.has(seg[0]) && seg.slice(1).join('.') !== '') {
    return { shape: 'bare', type: seg[0], okey: seg.slice(1).join('.') };
  }
  if (seg.length >= 3 && TYPES.has(seg[1]) && seg[0] !== '' && seg.slice(2).join('.') !== '') {
    return { shape: 'tenant', tid: seg[0], type: seg[1], okey: seg.slice(2).join('.') };
  }
  return { shape: 'unknown' };
}

function sameSet(a, b) {
  const l = [...new Set(a ?? [])].sort();
  const r = [...new Set(b ?? [])].sort();
  return l.length === r.length && l.every((t, i) => t === r[i]);
}

/** Upload time from the file name (`<ms>.<ext>`); unparsable → -1. */
function uploadMs(storagePath) {
  const file = storagePath.split('/').pop() ?? '';
  const m = /^(\d+)/.exec(file);
  return m ? Number(m[1]) : -1;
}

/** Copy of the doc's fields without id/okey, for a promoted doc (the source is never archived). */
function promotedData(doc, tenants) {
  const { id: _id, okey: _okey, tenants: _t, ...rest } = doc;
  return { ...rest, tenants };
}

/** Newest picture first; ties by id for a deterministic choice. */
function newest(docs) {
  return [...docs].sort((a, b) => uploadMs(b.storagePath) - uploadMs(a.storagePath) || a.id.localeCompare(b.id))[0];
}

export function planAvatarMigration({ avatars, persons }) {
  const steps = { M1: [], M2: [], M3: [], M4: [], M5: [], M6: [], M7: [] };
  const report = {
    unknownShape: [], noStoragePath: [], unexpectedPath: [],
    personSystemFiltered: [], personNoTenants: [], bareTenantOwned: [], allArchived: [],
  };
  const personSystem = new Set();
  const personNoTenants = new Set();

  /** The person's tenants without 'system', or undefined (missing person / no tenants). */
  function personTenants(okey) {
    const raw = persons.get(okey);
    if (raw === undefined) return undefined;
    if (raw.includes('system')) personSystem.add(okey);
    const own = raw.filter((t) => t && t !== 'system');
    if (own.length === 0) { personNoTenants.add(okey); return undefined; }
    return own;
  }

  const ids = new Set(avatars.map((a) => a.id));
  const valid = [];
  for (const doc of avatars) {
    const p = parseAvatarId(doc.id);
    if (p.shape === 'unknown') { report.unknownShape.push(doc.id); continue; }
    if (typeof doc.storagePath !== 'string' || doc.storagePath === '') { report.noStoragePath.push(doc.id); continue; }
    if (p.shape === 'bare' && !SHARED.has(p.type) && p.type !== 'person') { report.bareTenantOwned.push(doc.id); continue; }
    valid.push({ doc, p });
  }

  // M1: bare person → the person's tenants
  for (const { doc, p } of valid) {
    if (p.shape !== 'bare' || p.type !== 'person') continue;
    const tenants = personTenants(p.okey);
    if (!persons.has(p.okey)) { steps.M7.push(doc.id); continue; }
    if (!tenants) continue;
    if (!sameSet(doc.tenants, tenants)) steps.M1.push({ kind: 'set', id: doc.id, data: { tenants } });
  }

  // M2 / M5: promote the newest override where no bare doc exists
  const removed = new Set();
  function promote(type, step) {
    const groups = new Map();
    for (const { doc, p } of valid) {
      if (p.shape !== 'tenant' || p.type !== type || ids.has(`${type}.${p.okey}`)) continue;
      if (!groups.has(p.okey)) groups.set(p.okey, []);
      groups.get(p.okey).push(doc);
    }
    for (const [okey, docs] of groups) {
      let tenants;
      if (type === 'person') {
        if (!persons.has(okey)) { steps.M7.push(...docs.map((d) => d.id)); continue; }
        tenants = personTenants(okey);
        if (!tenants) continue;
      }
      // a promoted portrait is never archived: the newest live override wins; none left → promote nothing
      const live = docs.filter((d) => d.isArchived !== true);
      if (live.length === 0) { report.allArchived.push(`${type}.${okey}`); continue; }
      const target = avatarDoc(type, okey, undefined, tenants);
      const src = newest(live);
      steps[step].push({ kind: 'create', id: target.id, from: src.id, data: promotedData(src, target.tenants) });
      steps[step].push({ kind: 'delete', id: src.id });
      removed.add(src.id);
    }
  }
  promote('person', 'M2');
  promote('org', 'M5'); // planned here, applied after M4 — it depends on neither M3 nor M4

  // M3: remaining tenant docs carry their own tenant only
  for (const { doc, p } of valid) {
    if (p.shape !== 'tenant' || removed.has(doc.id)) continue;
    if (!(doc.tenants?.length === 1 && doc.tenants[0] === p.tid)) steps.M3.push({ kind: 'set', id: doc.id, data: { tenants: [p.tid] } });
  }

  // M4: bare org/location → ['system']
  for (const { doc, p } of valid) {
    if (p.shape !== 'bare' || !SHARED.has(p.type)) continue;
    if (!(doc.tenants?.length === 1 && doc.tenants[0] === 'system')) steps.M4.push({ kind: 'set', id: doc.id, data: { tenants: ['system'] } });
  }

  // M6: surviving overrides whose object lies in another tenant's folder → copy into their own folder
  for (const { doc, p } of valid) {
    if (p.shape !== 'tenant' || removed.has(doc.id)) continue;
    const seg = doc.storagePath.split('/');
    if (seg[0] !== 'tenant' || seg.length < 3 || seg.some((s) => s === '' || s === '.' || s === '..')) {
      report.unexpectedPath.push(doc.id);
      continue;
    }
    if (seg[1] === p.tid) continue;
    const file = seg[seg.length - 1];
    steps.M6.push({ kind: 'copyObject', id: doc.id, from: doc.storagePath, to: `tenant/${p.tid}/${p.type}/${p.okey}/avatar/${file}` });
  }

  report.personSystemFiltered = [...personSystem];
  report.personNoTenants = [...personNoTenants];
  return { steps, report };
}

/** Pure simulation of a plan on the avatar list (tests, idempotency checks). */
export function applyAvatarPlan(avatars, steps) {
  const byId = new Map(avatars.map((a) => [a.id, { ...a }]));
  for (const step of ['M1', 'M2', 'M3', 'M4', 'M5', 'M6']) {
    for (const op of steps[step]) {
      if (op.kind === 'set') byId.set(op.id, { ...byId.get(op.id), ...op.data });
      else if (op.kind === 'create') byId.set(op.id, { id: op.id, ...op.data });
      else if (op.kind === 'delete') byId.delete(op.id);
      else if (op.kind === 'copyObject') byId.set(op.id, { ...byId.get(op.id), storagePath: op.to });
    }
  }
  return [...byId.values()];
}
