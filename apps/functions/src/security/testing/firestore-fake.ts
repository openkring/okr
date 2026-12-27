// In-memory stand-in for the firebase-admin Firestore surface the security functions use
// (spec 1.228). Test-only: point `vi.mock('firebase-admin/firestore', …)` at an instance.
//
// Covers: collection/doc (nested subcollections), doc get/set(merge)/update/create/delete,
// collection get (ordered by document id, like a real query without orderBy), where('==' | '<' |
// '<=' | '>' | '>=' | 'in' | 'array-contains' | 'array-contains-any'; a dotted field path reads nested maps), orderBy(field, dir), startAfter(snapshot), limit, batch() (applied at
// commit, all or nothing per commit; the 500-write cap is enforced), getAll, and runTransaction
// with OPTIMISTIC retry: every doc read in a transaction is versioned, and the commit fails and the
// whole callback reruns when one of them changed in the meantime (a concurrent commit). The real
// server locks pessimistically, but the observable outcome — one of two racing transactions sees
// the other's write — is the same. A `readOnly` transaction (a consistent snapshot on the server)
// is modelled the same way: it reruns until its reads were not changed underneath it.
// Writes understand nested maps (`set(..., { merge: true })` merges them key by key, like the server)
// and the `FieldValue` sentinels `increment`, `arrayUnion` and `delete` — mock `FieldValue` with `FakeFieldValue`.
// An `update` replaces the whole value of each field it names; a key with a dot (`details.observeOnly`) is a path into nested maps.
// A doc `set(data, { mergeFields })` writes only the listed fields (strings are dotted paths, a `FieldPath`
// — mock it with `FakeFieldPath` — keeps its segments literal), and fails when `data` lacks one, like the server.
// `holdCommits(n)` makes the first n attempts wait at commit until all n have finished reading,
// so a test can force a genuine interleaving.
// Every commit (transaction, batch, single write) has its own `updateTime`, shared by all documents it writes. Unlike on
// the server, a write that changes nothing gets a new one too.
import { randomBytes } from 'node:crypto';

type Data = Record<string, unknown>;
type Op = '==' | '<' | '<=' | '>' | '>=' | 'in' | 'array-contains' | 'array-contains-any';

interface Stored { data: Data; version: number; updateTime: FakeUpdateTime }

/** Stand-in for the `Timestamp` of a commit: later commits are greater, only the same commit is equal. */
export class FakeUpdateTime {
  private static last = 0;
  public readonly seconds = 1_700_000_000;
  private constructor(public readonly nanoseconds: number) {}
  public static next(): FakeUpdateTime { return new FakeUpdateTime(++FakeUpdateTime.last * 1000); }
  public isEqual(other: { seconds: number; nanoseconds: number }): boolean {
    return this.seconds === other.seconds && this.nanoseconds === other.nanoseconds;
  }
}

let versionSeq = 0;
const nextVersion = (): number => ++versionSeq;

function compare(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === undefined || a === null) return -1;
  if (b === undefined || b === null) return 1;
  return (a as number | string) < (b as number | string) ? -1 : 1;
}

/** The value of a field, a dotted path (`details.books`) read into nested maps like the server does. */
function fieldOf(data: Data, field: string): unknown {
  if (field in data || !field.includes('.')) return data[field];
  let v: unknown = data;
  for (const part of field.split('.')) {
    if (v === null || typeof v !== 'object') return undefined;
    v = (v as Data)[part];
  }
  return v;
}

function matches(value: unknown, op: Op, expected: unknown): boolean {
  switch (op) {
    // arrays compare by content, as on the server
    case '==': return Array.isArray(expected) ? JSON.stringify(value) === JSON.stringify(expected) : value === expected;
    case '<': return value !== undefined && compare(value, expected) < 0;
    case '<=': return value !== undefined && compare(value, expected) <= 0;
    case '>': return value !== undefined && compare(value, expected) > 0;
    case '>=': return value !== undefined && compare(value, expected) >= 0;
    case 'in': return (expected as unknown[]).includes(value);
    case 'array-contains': return Array.isArray(value) && value.includes(expected);
    case 'array-contains-any': return Array.isArray(value) && (expected as unknown[]).some((x) => value.includes(x));
  }
}

/** Stand-in for `FieldValue`: only the sentinels the security functions use. */
export class FakeFieldValue {
  private constructor(public readonly kind: 'increment' | 'arrayUnion' | 'delete', public readonly arg: number | unknown[]) {}
  public static increment(n: number): FakeFieldValue { return new FakeFieldValue('increment', n); }
  public static delete(): FakeFieldValue { return new FakeFieldValue('delete', []); }
  public static arrayUnion(...items: unknown[]): FakeFieldValue { return new FakeFieldValue('arrayUnion', items); }
  public applyTo(prev: unknown): unknown {
    if (this.kind === 'increment') return (typeof prev === 'number' ? prev : 0) + (this.arg as number);
    const base = Array.isArray(prev) ? prev : [];
    return [...base, ...(this.arg as unknown[]).filter((x) => !base.includes(x))];
  }
}

/** Stand-in for `FieldPath`: its segments are field names taken literally (a '.' or ':' in one is no separator). */
export class FakeFieldPath {
  public readonly segments: readonly string[];
  public constructor(...segments: string[]) {
    if (!segments.length || segments.some((x) => typeof x !== 'string' || !x)) throw new Error('INVALID_ARGUMENT: empty field path segment');
    this.segments = segments;
  }
  public static documentId(): string { return '__name__'; }
}

type MergeField = string | FakeFieldPath | { segments: readonly string[] };
const segmentsOf = (f: MergeField): readonly string[] => (typeof f === 'string' ? f.split('.') : f.segments);

const isPlainObject = (v: unknown): v is Data =>
  v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/** Deep copy of plain data; class instances (Timestamp) are immutable and kept as they are. */
function cloneValue<T>(value: T): T {
  if (Array.isArray(value)) return value.map(cloneValue) as T;
  if (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cloneValue(v)])) as T;
  return value;
}

/** What a write leaves behind: `incoming` over `prev` (merge goes into nested maps), sentinels resolved. */
function applyWrite(prev: Data | undefined, incoming: Data, merge: boolean): Data {
  const out: Data = merge && prev ? cloneValue(prev) : {};
  for (const [k, v] of Object.entries(incoming)) {
    if (v instanceof FakeFieldValue && v.kind === 'delete') delete out[k];
    else if (v instanceof FakeFieldValue) out[k] = v.applyTo(out[k]);
    else if (isPlainObject(v)) out[k] = applyWrite(merge && isPlainObject(out[k]) ? out[k] : undefined, v, merge);
    else out[k] = cloneValue(v);
  }
  return out;
}

/**
 * What an `update` leaves behind, like the server: every key is a field path whose whole value is replaced. So a map given
 * as a value drops the keys it does not name, and a dotted key (`details.observeOnly`) changes only that one field.
 */
function applyUpdate(prev: Data, incoming: Data): Data {
  const out = cloneValue(prev);
  for (const [path, v] of Object.entries(incoming)) {
    const segs = path.split('.');
    let dst = out;
    for (const seg of segs.slice(0, -1)) {
      if (!isPlainObject(dst[seg])) dst[seg] = {};
      dst = dst[seg] as Data;
    }
    const last = segs[segs.length - 1];
    if (v instanceof FakeFieldValue && v.kind === 'delete') delete dst[last];
    else if (v instanceof FakeFieldValue) dst[last] = v.applyTo(dst[last]);
    else dst[last] = isPlainObject(v) ? applyWrite(undefined, v, false) : cloneValue(v);
  }
  return out;
}

/** Real Firestore rejects `undefined` at any depth (unless ignoreUndefinedProperties is set). */
function rejectUndefined(value: unknown, path: string): void {
  if (value === undefined) throw new Error(`Cannot use "undefined" as a Firestore value (found in field "${path}")`);
  if (Array.isArray(value)) value.forEach((v, i) => rejectUndefined(v, `${path}.${i}`));
  else if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) rejectUndefined(v, path ? `${path}.${k}` : k);
  }
}

export class FakeDocSnapshot {
  public constructor(
    public readonly ref: FakeDocRef,
    private readonly stored: Stored | undefined,
  ) {}
  public get id(): string { return this.ref.id; }
  public get exists(): boolean { return this.stored !== undefined; }
  public get updateTime(): FakeUpdateTime | undefined { return this.stored?.updateTime; }
  public data(): Data | undefined { return this.stored ? cloneValue(this.stored.data) : undefined; }
  /** A dotted path reads nested maps, like the server's snapshot. */
  public get(field: string): unknown { return this.stored ? fieldOf(this.stored.data, field) : undefined; }
}

export class FakeQuerySnapshot {
  public constructor(public readonly docs: FakeDocSnapshot[]) {}
  public get empty(): boolean { return this.docs.length === 0; }
  public get size(): number { return this.docs.length; }
}

export class FakeDocRef {
  public constructor(private readonly db: FakeFirestore, public readonly path: string) {}
  public get id(): string { return this.path.slice(this.path.lastIndexOf('/') + 1); }
  public collection(name: string): FakeCollectionRef { return new FakeCollectionRef(this.db, `${this.path}/${name}`); }
  public async get(): Promise<FakeDocSnapshot> { return new FakeDocSnapshot(this, this.db.read(this.path)); }
  public async set(data: Data, opts?: { merge?: boolean; mergeFields?: MergeField[] }): Promise<void> {
    if (opts?.mergeFields) this.db.writeFields(this.path, data, opts.mergeFields);
    else this.db.write(this.path, data, opts?.merge ?? false);
  }
  public async create(data: Data): Promise<void> {
    if (this.db.read(this.path)) throw Object.assign(new Error(`ALREADY_EXISTS: ${this.path}`), { code: 6 }); // the gRPC code
    this.db.write(this.path, data, false);
  }
  public async update(data: Data): Promise<void> {
    this.db.applyWrites([{ kind: 'update', path: this.path, data }]);
  }
  public async delete(): Promise<void> { this.db.remove(this.path); }
}

interface QueryState {
  filters: { field: string; op: Op; value: unknown }[];
  order?: { field: string; dir: 'asc' | 'desc' };
  limit?: number;
  after?: { value: unknown; id: string };
}

export class FakeQuery {
  public constructor(
    protected readonly db: FakeFirestore,
    public readonly path: string,
    protected readonly state: QueryState = { filters: [] },
  ) {}
  public where(field: string, op: Op, value: unknown): FakeQuery {
    return new FakeQuery(this.db, this.path, { ...this.state, filters: [...this.state.filters, { field, op, value }] });
  }
  public orderBy(field: string, dir: 'asc' | 'desc' = 'asc'): FakeQuery {
    return new FakeQuery(this.db, this.path, { ...this.state, order: { field, dir } });
  }
  /** Cursor after a document of an `orderBy` query (value of the order field, then id). */
  public startAfter(doc: FakeDocSnapshot): FakeQuery {
    const field = this.state.order?.field;
    if (!field) throw new Error('startAfter needs an orderBy');
    return new FakeQuery(this.db, this.path, { ...this.state, after: { value: doc.get(field), id: doc.id } });
  }
  public limit(n: number): FakeQuery {
    return new FakeQuery(this.db, this.path, { ...this.state, limit: n });
  }
  public async get(): Promise<FakeQuerySnapshot> {
    let rows = this.db.children(this.path)
      .filter(([, s]) => this.state.filters.every((f) => matches(fieldOf(s.data, f.field), f.op, f.value)));
    const order = this.state.order;
    if (order) {
      rows = rows.filter(([, s]) => s.data[order.field] !== undefined);
      rows.sort(([ia, a], [ib, b]) => {
        const c = compare(a.data[order.field], b.data[order.field]) || compare(ia, ib);
        return order.dir === 'desc' ? -c : c;
      });
    }
    const after = this.state.after;
    if (after && order) {
      const dir = order.dir === 'desc' ? -1 : 1;
      rows = rows.filter(([id, s]) => dir * (compare(s.data[order.field], after.value) || compare(id, after.id)) > 0);
    }
    if (this.state.limit !== undefined) rows = rows.slice(0, this.state.limit);
    return new FakeQuerySnapshot(rows.map(([id, s]) => new FakeDocSnapshot(new FakeDocRef(this.db, `${this.path}/${id}`), s)));
  }
}

export class FakeCollectionRef extends FakeQuery {
  public get id(): string { return this.path.slice(this.path.lastIndexOf('/') + 1); }
  public doc(id?: string): FakeDocRef {
    return new FakeDocRef(this.db, `${this.path}/${id ?? randomBytes(10).toString('hex')}`);
  }
  public async add(data: Data): Promise<FakeDocRef> {
    const ref = this.doc();
    await ref.set(data);
    return ref;
  }
}

type TxWrite =
  | { kind: 'set'; path: string; data: Data; merge: boolean }
  | { kind: 'update'; path: string; data: Data }
  | { kind: 'create'; path: string; data: Data }
  | { kind: 'delete'; path: string };

export class FakeTransaction {
  public readonly reads = new Map<string, number>(); // path → version seen (0 = absent)
  public readonly writes: TxWrite[] = [];
  public constructor(private readonly db: FakeFirestore) {}
  public async get(target: FakeDocRef | FakeQuery): Promise<FakeDocSnapshot | FakeQuerySnapshot> {
    if (target instanceof FakeDocRef) {
      const s = this.db.read(target.path);
      this.reads.set(target.path, s?.version ?? 0);
      return new FakeDocSnapshot(target, s);
    }
    const snap = await target.get();
    for (const d of snap.docs) this.reads.set(d.ref.path, this.db.read(d.ref.path)?.version ?? 0);
    return snap;
  }
  public set(ref: FakeDocRef, data: Data, opts?: { merge?: boolean }): this {
    this.writes.push({ kind: 'set', path: ref.path, data, merge: opts?.merge ?? false });
    return this;
  }
  public update(ref: FakeDocRef, data: Data): this { this.writes.push({ kind: 'update', path: ref.path, data }); return this; }
  public create(ref: FakeDocRef, data: Data): this { this.writes.push({ kind: 'create', path: ref.path, data }); return this; }
  public delete(ref: FakeDocRef): this { this.writes.push({ kind: 'delete', path: ref.path }); return this; }
}

export class FakeWriteBatch {
  private readonly writes: TxWrite[] = [];
  public constructor(private readonly db: FakeFirestore) {}
  public set(ref: FakeDocRef, data: Data, opts?: { merge?: boolean }): this {
    this.writes.push({ kind: 'set', path: ref.path, data, merge: opts?.merge ?? false });
    return this;
  }
  public update(ref: FakeDocRef, data: Data): this { this.writes.push({ kind: 'update', path: ref.path, data }); return this; }
  public delete(ref: FakeDocRef): this { this.writes.push({ kind: 'delete', path: ref.path }); return this; }
  public async commit(): Promise<void> {
    if (this.writes.length > 500) throw new Error('INVALID_ARGUMENT: a batch holds at most 500 writes');
    this.db.batchSizes.push(this.writes.length);
    this.db.applyWrites(this.writes);
  }
}

export class FakeFirestore {
  private readonly docs = new Map<string, Stored>();
  /** transaction attempts that failed at commit because a doc they read had changed */
  public retries = 0;
  /** committed transactions */
  public commits = 0;
  /** number of writes of every committed batch, in commit order */
  public readonly batchSizes: number[] = [];
  private gate?: { waiting: number; release: () => void; released: Promise<void> };

  public collection(path: string): FakeCollectionRef { return new FakeCollectionRef(this, path); }
  public doc(path: string): FakeDocRef { return new FakeDocRef(this, path); }
  public async getAll(...refs: FakeDocRef[]): Promise<FakeDocSnapshot[]> { return Promise.all(refs.map((r) => r.get())); }
  public batch(): FakeWriteBatch { return new FakeWriteBatch(this); }

  /** Make the next `n` transaction attempts wait at commit until all of them have finished reading. */
  public holdCommits(n: number): void {
    let release!: () => void;
    const released = new Promise<void>((r) => { release = r; });
    this.gate = { waiting: n, release, released };
  }

  public async runTransaction<T>(fn: (tx: FakeTransaction) => Promise<T>, opts?: { maxAttempts?: number; readOnly?: boolean }): Promise<T> {
    const maxAttempts = opts?.maxAttempts ?? 5;
    for (let attempt = 1; ; attempt++) {
      const tx = new FakeTransaction(this);
      const result = await fn(tx);
      if (opts?.readOnly && tx.writes.length) throw new Error('INVALID_ARGUMENT: write in a read-only transaction');
      const gate = this.gate;
      if (gate && gate.waiting > 0) {
        gate.waiting--;
        if (gate.waiting === 0) { this.gate = undefined; gate.release(); }
        await gate.released;
      }
      const stale = [...tx.reads].some(([path, v]) => (this.read(path)?.version ?? 0) !== v);
      if (!stale) {
        this.applyWrites(tx.writes);
        this.commits++;
        return result;
      }
      this.retries++;
      if (attempt >= maxAttempts) throw new Error('ABORTED: too much contention');
    }
  }

  // ── test helpers ─────────────────────────────────────────────────────────
  public seed(path: string, data: Data): void { this.write(path, data, false); }
  public dump(path: string): Data | undefined { return this.read(path) ? cloneValue(this.read(path)?.data) : undefined; }
  /** Direct mutation that bypasses everything (simulates tampering). */
  public tamper(path: string, patch: Data): void {
    const s = this.read(path);
    if (!s) throw new Error(`NOT_FOUND: ${path}`);
    s.data = { ...s.data, ...patch };
  }
  /** Document ids directly under a collection path, sorted. */
  public ids(collectionPath: string): string[] { return this.children(collectionPath).map(([id]) => id); }

  // ── internals ────────────────────────────────────────────────────────────
  public read(path: string): Stored | undefined { return this.docs.get(path); }
  public write(path: string, data: Data, merge: boolean, updateTime = FakeUpdateTime.next()): void {
    const prev = this.docs.get(path);
    rejectUndefined(data, '');
    const next = applyWrite(prev?.data, data, merge);
    this.docs.set(path, { data: next, version: nextVersion(), updateTime });
  }
  /** `set(data, { mergeFields })`: only the listed fields of `data` go over the stored doc. */
  public writeFields(path: string, data: Data, fields: MergeField[]): void {
    rejectUndefined(data, '');
    const out: Data = cloneValue(this.docs.get(path)?.data ?? {});
    for (const f of fields) {
      const segs = segmentsOf(f);
      let src: unknown = data;
      for (const seg of segs) src = isPlainObject(src) && seg in src ? src[seg] : undefined;
      if (src === undefined) throw new Error(`Input data is missing for field "${segs.join('.')}".`);
      let dst = out;
      for (const seg of segs.slice(0, -1)) {
        if (!isPlainObject(dst[seg])) dst[seg] = {};
        dst = dst[seg] as Data;
      }
      const last = segs[segs.length - 1];
      dst[last] = src instanceof FakeFieldValue ? src.applyTo(dst[last])
        : isPlainObject(src) ? applyWrite(undefined, src, false) : cloneValue(src);
    }
    this.docs.set(path, { data: out, version: nextVersion(), updateTime: FakeUpdateTime.next() });
  }
  public remove(path: string): void { this.docs.delete(path); }
  public children(collectionPath: string): [string, Stored][] {
    const prefix = `${collectionPath}/`;
    return [...this.docs]
      .filter(([p]) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'))
      .map(([p, s]): [string, Stored] => [p.slice(prefix.length), s])
      .sort(([a], [b]) => compare(a, b));
  }
  public applyWrites(writes: TxWrite[]): void {
    const updateTime = FakeUpdateTime.next();
    for (const w of writes) {
      if (w.kind === 'delete') this.remove(w.path);
      else if (w.kind === 'update') {
        const prev = this.read(w.path);
        if (!prev) throw new Error(`NOT_FOUND: ${w.path}`);
        rejectUndefined(w.data, '');
        this.docs.set(w.path, { data: applyUpdate(prev.data, w.data), version: nextVersion(), updateTime });
      } else if (w.kind === 'create') {
        if (this.read(w.path)) throw new Error(`ALREADY_EXISTS: ${w.path}`);
        this.write(w.path, w.data, false, updateTime);
      } else this.write(w.path, w.data, w.merge, updateTime);
    }
  }
}
