// A small in-memory Firestore for the credit, billing, newsletter and mailing specs: doc get/set/create/update, getAll,
// collection add, simple collection queries (where ==, in, ranges, array-contains; dotted field paths; select is a no-op), delete, batched writes, set with merge, FieldValue.arrayUnion/arrayRemove/increment, and transactions with optimistic
// concurrency like Firestore (versions per document, recorded on get, checked at commit, retried on conflict).
// Test-only: imported by *.spec.ts, never by production code.
import type { Firestore } from 'firebase-admin/firestore';

export type Doc = Record<string, unknown>;
export type Store = Record<string, Doc>; // keyed by full path

/** A patch over `prev` with FieldValue.arrayUnion / arrayRemove applied like Firestore (by their methodName). */
function merged(prev: Doc | undefined, patch: Doc): Doc {
  const out: Doc = { ...(prev ?? {}) };
  for (const [key, value] of Object.entries(patch)) {
    const t = value as { methodName?: string; elements?: unknown[] } | null;
    if (key.includes('.')) {
      // a dotted update path ('roles.uhuModerator') writes / deletes the nested field, like Firestore's update()
      const parts = key.split('.');
      let node = out as Doc;
      for (const part of parts.slice(0, -1)) {
        node[part] = { ...((node[part] as Doc | undefined) ?? {}) };
        node = node[part] as Doc;
      }
      const leaf = parts[parts.length - 1];
      if (t?.methodName === 'FieldValue.delete') delete node[leaf];
      else node[leaf] = value;
      continue;
    }
    const current = Array.isArray(out[key]) ? (out[key] as unknown[]) : [];
    if (t?.methodName === 'FieldValue.delete') delete out[key];
    else if (t?.methodName === 'FieldValue.arrayUnion') out[key] = [...current, ...(t.elements ?? []).filter((e) => !current.includes(e))];
    else if (t?.methodName === 'FieldValue.arrayRemove') out[key] = current.filter((e) => !(t.elements ?? []).includes(e));
    else if (t?.methodName === 'FieldValue.increment') out[key] = (Number(out[key]) || 0) + Number((t as { operand?: number }).operand ?? 0);
    else out[key] = value;
  }
  return out;
}

export function fakeDb(store: Store): Firestore {
  const versions: Record<string, number> = {};
  const ver = (p: string) => versions[p] ?? 0;
  const bump = (p: string) => { versions[p] = ver(p) + 1; };
  const docRef = (path: string): unknown => ({
    path,
    id: path.split('/').pop(),
    get: async () => ({
      id: path.split('/').pop(), exists: store[path] !== undefined, data: () => (store[path] ? { ...store[path] } : undefined),
      get: (field: string) => store[path]?.[field],
    }),
    set: async (d: Doc, opts?: { merge?: boolean }) => { store[path] = opts?.merge ? merged(store[path], d) : d; bump(path); },
    create: async (d: Doc) => {
      if (store[path] !== undefined) throw Object.assign(new Error(`document ${path} already exists`), { code: 6 });
      store[path] = d;
      bump(path);
    },
    update: async (d: Doc) => {
      if (!store[path]) throw new Error(`no document ${path}`);
      store[path] = merged(store[path], d);
      bump(path);
    },
    delete: async () => { delete store[path]; bump(path); },
    collection: (name: string) => colRef(`${path}/${name}`),
  });
  let autoId = 0;
  type Filter = { field: string; op: string; value: unknown };
  const matches = (d: Doc, f: Filter): boolean => {
    // a dotted field path ('receiver.key') reads the nested value, like Firestore
    const v = f.field.split('.').reduce<unknown>((o, k) => (o as Doc | undefined)?.[k], d) as never;
    switch (f.op) {
      case '==': return v === f.value;
      case '>=': return v >= (f.value as never);
      case '>': return v > (f.value as never);
      case '<=': return v <= (f.value as never);
      case '<': return v < (f.value as never);
      case 'in': return (f.value as unknown[]).includes(v);
      case 'array-contains': return Array.isArray(v) && (v as unknown[]).includes(f.value);
      default: throw new Error(`fakeDb: unsupported operator ${f.op}`);
    }
  };
  // a query over the direct children of a collection path; equality, range and array-contains filters
  const query = (path: string, filters: Filter[]): unknown => ({
    where: (field: string, op: string, value: unknown) => query(path, [...filters, { field, op, value }]),
    limit: () => query(path, filters), // the specs' result sets are tiny; a limit changes nothing here
    select: () => query(path, filters), // a field mask changes nothing for the specs
    get: async () => {
      const docs = Object.keys(store)
        .filter((p) => p.startsWith(`${path}/`) && !p.slice(path.length + 1).includes('/'))
        .filter((p) => filters.every((f) => matches(store[p], f)))
        .map((p) => ({ id: p.split('/').pop(), ref: docRef(p), data: () => ({ ...store[p] }) }));
      return { docs, empty: docs.length === 0, size: docs.length };
    },
  });
  const colRef = (path: string): unknown => ({
    path,
    doc: (id?: string) => docRef(`${path}/${id ?? `auto${++autoId}`}`),
    where: (field: string, op: string, value: unknown) => query(path, [{ field, op, value }]),
    get: async () => (query(path, []) as { get(): Promise<unknown> }).get(),
    add: async (d: Doc) => {
      const ref = docRef(`${path}/auto${++autoId}`) as { set(d: Doc): Promise<void> };
      await ref.set(d);
      return ref;
    },
  });
  const pathOf = (r: unknown) => (r as { path: string }).path;
  return {
    collection: (name: string) => colRef(name),
    getAll: async (...refs: unknown[]) => Promise.all(refs.map((r) => (r as { get(): Promise<unknown> }).get())),
    batch: () => {
      const ops: (() => void)[] = [];
      const batch = {
        delete: (r: unknown) => { ops.push(() => { delete store[pathOf(r)]; bump(pathOf(r)); }); return batch; },
        set: (r: unknown, d: Doc, opts?: { merge?: boolean }) => { ops.push(() => { store[pathOf(r)] = opts?.merge ? merged(store[pathOf(r)], d) : d; bump(pathOf(r)); }); return batch; },
        update: (r: unknown, d: Doc) => { ops.push(() => { if (!store[pathOf(r)]) throw new Error(`no document ${pathOf(r)}`); store[pathOf(r)] = merged(store[pathOf(r)], d); bump(pathOf(r)); }); return batch; },
        commit: async () => { ops.forEach((op) => op()); },
      };
      return batch;
    },
    runTransaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      for (let attempt = 0; attempt < 5; attempt++) {
        const reads = new Map<string, number>();
        const writes: (() => void)[] = [];
        const result = await fn({
          get: async (r: unknown) => {
            const p = pathOf(r);
            reads.set(p, ver(p));
            const snap = await (r as { get(): Promise<unknown> }).get();
            await new Promise(res => setTimeout(res, 0)); // let a concurrent transaction read too
            return snap;
          },
          set: (r: unknown, d: Doc, opts?: { merge?: boolean }) => writes.push(() => { store[pathOf(r)] = opts?.merge ? merged(store[pathOf(r)], d) : d; bump(pathOf(r)); }),
          update: (r: unknown, d: Doc) => writes.push(() => { store[pathOf(r)] = merged(store[pathOf(r)], d); bump(pathOf(r)); }),
          create: (r: unknown, d: Doc) => writes.push(() => {
            if (store[pathOf(r)] !== undefined) throw Object.assign(new Error(`document ${pathOf(r)} already exists`), { code: 6 });
            store[pathOf(r)] = d;
            bump(pathOf(r));
          }),
        });
        if ([...reads].every(([p, v]) => ver(p) === v)) { writes.forEach(w => w()); return result; }
      }
      throw new Error('too much contention');
    },
  } as unknown as Firestore;
}
