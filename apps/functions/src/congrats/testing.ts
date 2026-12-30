import { FieldValue } from 'firebase-admin/firestore';
import type { Firestore } from 'firebase-admin/firestore';

type Data = Record<string, unknown>;

/** The part of Firestore and of the private bucket that the template functions use. Imported by specs only. */
export class FakeStore {
  public readonly docs = new Map<string, Data>();
  public readonly files = new Set<string>();
  /** paths whose create() fails */
  public readonly failing = new Set<string>();

  public list(collection: string): (Data & { id: string })[] {
    return [...this.docs].filter(([path]) => path.startsWith(`${collection}/`)).map(([path, data]) => ({ id: path.slice(collection.length + 1), ...data }));
  }

  private ref(path: string) {
    return {
      get: async () => this.snap(path),
      create: async (data: Data) => {
        if (this.failing.has(path)) throw Object.assign(new Error(`unavailable: ${path}`), { code: 14 });
        if (this.docs.has(path)) throw Object.assign(new Error(`already exists: ${path}`), { code: 6 });
        this.docs.set(path, data);
      },
      update: async (change: Data) => this.update(path, change),
    };
  }

  private update(path: string, change: Data): void {
    const next = structuredClone(this.docs.get(path) ?? {});
    for (const [field, value] of Object.entries(change)) {
      const keys = field.split('.');
      const last = keys.pop() as string;
      const target = keys.reduce<Data>((data, key) => (data[key] ??= {}) as Data, next);
      if (value instanceof FieldValue) delete target[last]; else target[last] = value;
    }
    this.docs.set(path, next);
  }

  private snap(path: string) {
    const data = this.docs.get(path);
    return { id: path.split('/')[1], exists: !!data, ref: this.ref(path), data: () => data, get: (field: string) => data?.[field] };
  }

  private query(collection: string, tests: ((data: Data) => boolean)[]): unknown {
    return {
      where: (field: string, op: string, value: unknown) => this.query(collection, [...tests,
        (data) => op === 'array-contains' ? ((data[field] as unknown[]) ?? []).includes(value) : data[field] === value]),
      select: () => this.query(collection, tests),
      get: async () => ({ docs: [...this.docs].filter(([path, data]) => path.startsWith(`${collection}/`) && tests.every(t => t(data))).map(([path]) => this.snap(path)) }),
      doc: (id: string) => this.ref(`${collection}/${id}`),
    };
  }

  public readonly db = {
    collection: (name: string) => this.query(name, []),
    runTransaction: async (run: (tx: unknown) => Promise<unknown>) => run({
      get: (ref: { get: () => Promise<unknown> }) => ref.get(),
      update: (ref: { update: (change: Data) => Promise<void> }, change: Data) => ref.update(change),
    }),
  } as unknown as Firestore;

  public readonly bucket = {
    file: (path: string) => ({
      path,
      copy: async (target: { path: string }) => {
        if (!this.files.has(path)) throw new Error(`no such file: ${path}`);
        this.files.add(target.path);
      },
      save: async () => { this.files.add(path); },
      delete: async () => { this.files.delete(path); },
      download: async () => [Buffer.from(path)],
    }),
  };
}
