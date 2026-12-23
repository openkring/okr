import { describe, expect, it } from 'vitest';

import {
  cleanDrawingVersions, DRAWING_CLEANUP_BUDGET_MS, DRAWING_CLEANUP_MAX_DRAWINGS, DRAWING_CLEANUP_MAX_FILE_BYTES, DRAWING_CLEANUP_WINDOW_DAYS,
  type DrawingRow, type DrawingVersionsPorts, type VersionRow,
} from './drawing-versions.job';

const TID = 'scs';
const NOW = new Date('2026-11-29T02:15:00Z'); // Sunday 03:15 Zurich
/** A drawing key as Firestore makes it (20 letters and digits). */
const K = (name: string): string => name.padEnd(20, 'X');

function base(drawingKey: string, savedAt: string): string {
  return `tenant/${TID}/document/${drawingKey}-${savedAt.replace(/[:.]/g, '-')}`;
}

/** In-memory Firestore + Storage of drawings and their version chains. */
class Fake implements DrawingVersionsPorts {
  public drawings: DrawingRow[] = [];
  public docs = new Map<string, VersionRow>();
  public files = new Map<string, unknown>();   // path → JSON content (or a string for svg/png)
  public log: string[] = [];
  public listLimit = 0;
  public failRelink = false;
  private clock = 0;

  public nowMs(): number { return this.clock; }

  public async listDrawings(sinceIso: string, limit: number): Promise<DrawingRow[]> {
    this.listLimit = limit;
    return this.drawings
      .filter((d) => (d.updatedAt ?? '') >= sinceIso)
      .sort((a, b) => (a.updatedAt ?? '').localeCompare(b.updatedAt ?? '') || a.okey.localeCompare(b.okey))
      .slice(0, limit);
  }

  public async readVersion(key: string): Promise<VersionRow | undefined> {
    const doc = this.docs.get(key);
    return doc ? { ...doc } : undefined;
  }

  public jsonReads = 0;

  public async readJson(path: string): Promise<unknown> {
    this.jsonReads++;
    if (!this.files.has(path)) throw new Error(`404 ${path}`);
    return this.files.get(path);
  }

  public sizes = new Map<string, number>();   // size overrides (path → bytes)

  public async fileSize(path: string): Promise<number | undefined> {
    if (this.sizes.has(path)) return this.sizes.get(path);
    const f = this.files.get(path);
    if (f === undefined) return undefined;
    return typeof f === 'string' ? f.length : JSON.stringify(f).length;
  }

  public async relink(updates: { key: string; priorVersionKey: string }[]): Promise<void> {
    if (this.failRelink) throw new Error('relink failed');
    for (const u of updates) {
      const doc = this.docs.get(u.key);
      if (!doc) throw new Error(`no doc ${u.key}`);
      doc.priorVersionKey = u.priorVersionKey;
      this.log.push(`relink ${u.key}->${u.priorVersionKey}`);
    }
  }

  public async deleteVersions(keys: string[]): Promise<void> {
    for (const k of keys) {
      this.docs.delete(k);
      this.log.push(`deleteDoc ${k}`);
    }
  }

  public async deleteFile(path: string): Promise<void> {
    this.files.delete(path);   // a missing file is fine (404 ignored)
    this.log.push(`deleteFile ${path}`);
  }

  /** Adds a drawing whose versions are saved at `times` (oldest first); returns the version keys, oldest first. */
  public addDrawing(
    okey: string, times: string[], opts: { objects?: number[]; svgSizes?: number[]; notes?: Record<number, string>; isArchived?: boolean } = {},
  ): string[] {
    const keys: string[] = [];
    times.forEach((savedAt, i) => {
      const key = `${okey}-v${i}`;
      const b = base(okey, savedAt);
      const svgSize = opts.svgSizes?.[i] ?? 1000;
      this.docs.set(key, {
        okey: key, tenants: [TID], type: 'drawing', fullPath: b + '.okrdraw.json', version: savedAt,
        priorVersionKey: i > 0 ? keys[i - 1] : '',
        notes: opts.notes?.[i],
        renderings: [
          { format: 'svg', fullPath: b + '.svg', size: svgSize },
          { format: 'png', fullPath: b + '.png', size: 10 },
        ],
      });
      const count = opts.objects?.[i] ?? 5;
      this.files.set(b + '.okrdraw.json', { format: 'okr-drawing', version: 1, fabric: { objects: Array.from({ length: count }, () => ({})) } });
      this.files.set(b + '.svg', 'x'.repeat(svgSize));
      this.files.set(b + '.png', 'png');
      keys.push(key);
    });
    this.drawings.push({
      okey, tenants: [TID], isArchived: opts.isArchived ?? false, documentKey: keys[keys.length - 1],
      updatedAt: times[times.length - 1], versionCount: times.length,
    });
    return keys;
  }

  /** Version keys reachable from the drawing's current version, newest first. */
  public chain(okey: string): string[] {
    const out: string[] = [];
    let key = this.drawings.find((d) => d.okey === okey)?.documentKey ?? '';
    while (key) {
      out.push(key);
      key = this.docs.get(key)?.priorVersionKey ?? '';
    }
    return out;
  }
}

/** Five saves on one day (2026-11-20, within 30 days): only the last of the day stays. */
const SAME_DAY = ['2026-11-20T08:00:00.000Z', '2026-11-20T09:00:00.000Z', '2026-11-20T10:00:00.000Z', '2026-11-20T11:00:00.000Z', '2026-11-20T12:00:00.000Z'];
/** Two days, two saves each, then the current save today. */
const TWO_DAYS = ['2026-11-20T08:00:00.000Z', '2026-11-20T09:00:00.000Z', '2026-11-21T08:00:00.000Z', '2026-11-21T09:00:00.000Z', '2026-11-28T10:00:00.000Z'];

describe('cleanDrawingVersions', () => {
  it('thins a chain: thinned versions lose their files and document, the next kept version links past them', async () => {
    const fake = new Fake();
    const [v0, v1, v2, v3, v4] = fake.addDrawing(K('d1'), TWO_DAYS);
    const result = await cleanDrawingVersions(NOW, fake);

    expect(result).toEqual({ drawings: 1, deleted: 2 });
    expect(fake.chain(K('d1'))).toEqual([v4, v3, v1]);
    expect(fake.docs.has(v0)).toBe(false);
    expect(fake.docs.has(v2)).toBe(false);
    for (const savedAt of [TWO_DAYS[0], TWO_DAYS[2]]) {
      for (const ext of ['.okrdraw.json', '.svg', '.png']) expect(fake.files.has(base(K('d1'), savedAt) + ext)).toBe(false);
    }
    for (const savedAt of [TWO_DAYS[1], TWO_DAYS[3], TWO_DAYS[4]]) {
      for (const ext of ['.okrdraw.json', '.svg', '.png']) expect(fake.files.has(base(K('d1'), savedAt) + ext)).toBe(true);
    }
    expect(fake.docs.get(v3)?.priorVersionKey).toBe(v1);
    expect(fake.docs.get(v1)?.priorVersionKey).toBe('');
  });

  it('relinks before it deletes anything', async () => {
    const fake = new Fake();
    fake.addDrawing(K('d1'), SAME_DAY);
    await cleanDrawingVersions(NOW, fake);
    const firstDelete = fake.log.findIndex((l) => l.startsWith('delete'));
    const lastRelink = fake.log.map((l) => l.startsWith('relink')).lastIndexOf(true);
    expect(lastRelink).toBeGreaterThanOrEqual(0);
    expect(lastRelink).toBeLessThan(firstDelete);
  });

  it('deletes nothing when the relink fails', async () => {
    const fake = new Fake();
    const keys = fake.addDrawing(K('d1'), SAME_DAY);
    fake.failRelink = true;
    const result = await cleanDrawingVersions(NOW, fake);
    expect(result.deleted).toBe(0);
    expect(keys.every((k) => fake.docs.has(k))).toBe(true);
    expect(fake.log.some((l) => l.startsWith('delete'))).toBe(false);
  });

  it('a second run deletes nothing', async () => {
    const fake = new Fake();
    fake.addDrawing(K('d1'), TWO_DAYS);
    fake.addDrawing(K('d2'), SAME_DAY, { notes: { 4: 'restoredFrom:' + K('d2') + '-v1' } });
    const first = await cleanDrawingVersions(NOW, fake);
    expect(first.deleted).toBeGreaterThan(0);
    fake.log = [];
    const second = await cleanDrawingVersions(NOW, fake);
    expect(second.deleted).toBe(0);
    expect(fake.log).toEqual([]);
  });

  it('handles at most 500 drawings per run', async () => {
    const fake = new Fake();
    for (let i = 0; i < DRAWING_CLEANUP_MAX_DRAWINGS + 1; i++) fake.addDrawing(K(`d${String(i).padStart(4, '0')}`), ['2026-11-20T08:00:00.000Z', '2026-11-20T09:00:00.000Z']);
    const result = await cleanDrawingVersions(NOW, fake);
    expect(DRAWING_CLEANUP_MAX_DRAWINGS).toBe(500);
    expect(fake.listLimit).toBe(500);
    expect(result).toEqual({ drawings: 500, deleted: 500 });
    // the newest one (ordered last) waits for the next run
    expect(fake.docs.has(K('d0500') + '-v0')).toBe(true);
  });

  it('never deletes the current version, even when another version looks newer by its time', async () => {
    const fake = new Fake();
    // a client clock off by two hours: the current version (v1) claims an earlier time than its prior one
    const [v0, v1] = fake.addDrawing(K('d1'), ['2026-11-20T08:00:00.000Z', '2026-11-20T06:00:00.000Z']);
    const result = await cleanDrawingVersions(NOW, fake);
    expect(result.deleted).toBe(0);
    expect(fake.chain(K('d1'))).toEqual([v1, v0]);
  });

  it('keeps a version someone restored from, and the restoring version', async () => {
    const fake = new Fake();
    const [v0, v1, v2, v3, v4] = fake.addDrawing(K('d1'), SAME_DAY, { notes: { 2: 'restoredFrom:' + K('d1') + '-v0' } });
    await cleanDrawingVersions(NOW, fake);
    expect(fake.chain(K('d1'))).toEqual([v4, v2, v0]);
    expect(fake.docs.has(v1)).toBe(false);
    expect(fake.docs.has(v3)).toBe(false);
  });

  it('keeps a bigger change (object count) against the last kept version', async () => {
    const fake = new Fake();
    const [v0, v1, v2, v3, v4] = fake.addDrawing(K('d1'), TWO_DAYS, { objects: [5, 5, 50, 50, 50] });
    await cleanDrawingVersions(NOW, fake);
    // walk oldest → newest: v1 is kept (last of its day), v2 has 45 objects more than v1 → kept as well
    expect(fake.chain(K('d1'))).toEqual([v4, v3, v2, v1]);
    expect(fake.docs.has(v0)).toBe(false);
  });

  it('keeps a bigger change (SVG size) recorded on the rendering', async () => {
    const fake = new Fake();
    const times = ['2026-11-19T09:00:00.000Z', '2026-11-20T08:00:00.000Z', '2026-11-20T09:00:00.000Z'];
    const [v0, v1, v2] = fake.addDrawing(K('d1'), times, { svgSizes: [1000, 2000, 2000] });
    await cleanDrawingVersions(NOW, fake);
    expect(fake.chain(K('d1'))).toEqual([v2, v1, v0]);
  });

  it('thins a small change (SVG size below 25 %)', async () => {
    const fake = new Fake();
    const times = ['2026-11-19T09:00:00.000Z', '2026-11-20T08:00:00.000Z', '2026-11-20T09:00:00.000Z'];
    const [v0, v1, v2] = fake.addDrawing(K('d1'), times, { svgSizes: [1000, 1100, 1100] });
    await cleanDrawingVersions(NOW, fake);
    expect(fake.chain(K('d1'))).toEqual([v2, v0]);
    expect(fake.docs.has(v1)).toBe(false);
  });

  it('skips an archived drawing', async () => {
    const fake = new Fake();
    const keys = fake.addDrawing(K('d1'), SAME_DAY, { isArchived: true });
    const result = await cleanDrawingVersions(NOW, fake);
    expect(result.deleted).toBe(0);
    expect(keys.every((k) => fake.docs.has(k))).toBe(true);
  });

  it('skips a drawing with an invalid version time and goes on with the next', async () => {
    const fake = new Fake();
    const bad = fake.addDrawing(K('d1'), SAME_DAY);
    (fake.docs.get(bad[2]) as VersionRow).version = 'not a date';
    fake.addDrawing(K('d2'), SAME_DAY);
    const result = await cleanDrawingVersions(NOW, fake);
    expect(bad.every((k) => fake.docs.has(k))).toBe(true);
    expect(result.deleted).toBe(4);
  });

  it('skips a drawing whose chain is broken (missing link)', async () => {
    const fake = new Fake();
    const keys = fake.addDrawing(K('d1'), SAME_DAY);
    fake.docs.delete(keys[1]);
    await cleanDrawingVersions(NOW, fake);
    expect([keys[0], keys[2], keys[3], keys[4]].every((k) => fake.docs.has(k))).toBe(true);
  });

  it('skips a drawing whose chain has a cycle', async () => {
    const fake = new Fake();
    const keys = fake.addDrawing(K('d1'), SAME_DAY);
    (fake.docs.get(keys[0]) as VersionRow).priorVersionKey = keys[3];
    const result = await cleanDrawingVersions(NOW, fake);
    expect(result.deleted).toBe(0);
    expect(keys.every((k) => fake.docs.has(k))).toBe(true);
  });

  it('skips a drawing whose chain reaches a document that is no version of it', async () => {
    const fake = new Fake();
    const keys = fake.addDrawing(K('d1'), SAME_DAY);
    (fake.docs.get(keys[1]) as VersionRow).type = 'doc';
    const result = await cleanDrawingVersions(NOW, fake);
    expect(result.deleted).toBe(0);
  });

  it('skips a drawing whose version file cannot be read', async () => {
    const fake = new Fake();
    const keys = fake.addDrawing(K('d1'), SAME_DAY);
    fake.files.delete(base(K('d1'), SAME_DAY[0]) + '.okrdraw.json');
    const result = await cleanDrawingVersions(NOW, fake);
    expect(result.deleted).toBe(0);
    expect(keys.every((k) => fake.docs.has(k))).toBe(true);
  });

  it('never deletes a file outside the drawing\'s own version files (pictures are shared)', async () => {
    const fake = new Fake();
    const keys = fake.addDrawing(K('drawing'), SAME_DAY);
    const picture = `tenant/${TID}/document/drawing-image-abc.png`;
    fake.files.set(picture, 'png');
    const foreign = `tenant/${TID}/document/other-file.svg`;
    fake.files.set(foreign, 'svg');
    const v0 = fake.docs.get(keys[0]) as VersionRow;
    v0.renderings = [...(v0.renderings ?? []), { format: 'png', fullPath: picture, size: 3 }, { format: 'x', fullPath: foreign, size: 3 }];
    await cleanDrawingVersions(NOW, fake);
    expect(fake.docs.has(keys[0])).toBe(false);
    expect(fake.files.has(picture)).toBe(true);
    expect(fake.files.has(foreign)).toBe(true);
  });

  it('looks only at drawings saved within the cleanup window', async () => {
    const fake = new Fake();
    const old = ['2026-08-01T08:00:00.000Z', '2026-08-01T09:00:00.000Z'];
    const keys = fake.addDrawing(K('d1'), old);
    expect(DRAWING_CLEANUP_WINDOW_DAYS).toBeGreaterThanOrEqual(38);
    const result = await cleanDrawingVersions(NOW, fake);
    expect(result).toEqual({ drawings: 0, deleted: 0 });
    expect(keys.every((k) => fake.docs.has(k))).toBe(true);
  });

  it('stops starting new drawings once the time budget is used up', async () => {
    const fake = new Fake();
    fake.addDrawing(K('d1'), SAME_DAY);
    fake.addDrawing(K('d2'), SAME_DAY);
    let calls = 0;
    fake.nowMs = () => (calls++ === 0 ? 0 : 10_000_000);
    const result = await cleanDrawingVersions(NOW, fake, { concurrency: 1 });
    expect(result.drawings).toBe(0);
    expect(result.deleted).toBe(0);
  });

  describe('delete authority (security review fix round 1)', () => {
    it('deletes only the computed version files, never a path a version document names', async () => {
      const fake = new Fake();
      const keys = fake.addDrawing(K('d1'), SAME_DAY);
      const victim = `tenant/${TID}/document/someone-else.pdf`;
      fake.files.set(victim, 'pdf');
      const v0 = fake.docs.get(keys[0]) as VersionRow;
      v0.renderings = [{ format: 'svg', fullPath: victim, size: 1000 }, { format: 'png', fullPath: `tenant/other/document/${K('d1')}-x.png`, size: 3 }];
      await cleanDrawingVersions(NOW, fake);
      expect(fake.docs.has(keys[0])).toBe(false);
      expect(fake.files.has(victim)).toBe(true);
      expect(fake.log.filter((l) => l.startsWith('deleteFile')).every((l) => l.startsWith(`deleteFile tenant/${TID}/document/${K('d1')}-2026-`))).toBe(true);
    });

    it('skips a drawing when a version document names a file that is not its computed path', async () => {
      const fake = new Fake();
      const keys = fake.addDrawing(K('d1'), SAME_DAY);
      (fake.docs.get(keys[0]) as VersionRow).fullPath = `tenant/${TID}/document/someone-else.okrdraw.json`;
      const result = await cleanDrawingVersions(NOW, fake);
      expect(result.deleted).toBe(0);
      expect(fake.log).toEqual([]);
    });

    it('skips a drawing with a version of another tenant', async () => {
      const fake = new Fake();
      const keys = fake.addDrawing(K('d1'), SAME_DAY);
      (fake.docs.get(keys[1]) as VersionRow).tenants = ['other'];
      const result = await cleanDrawingVersions(NOW, fake);
      expect(result.deleted).toBe(0);
      expect(keys.every((k) => fake.docs.has(k))).toBe(true);
    });

    it('skips a version with more than one tenant', async () => {
      const fake = new Fake();
      const keys = fake.addDrawing(K('d1'), SAME_DAY);
      (fake.docs.get(keys[1]) as VersionRow).tenants = [TID, 'other'];
      expect((await cleanDrawingVersions(NOW, fake)).deleted).toBe(0);
    });

    it('skips a drawing that belongs to more than one tenant', async () => {
      const fake = new Fake();
      const keys = fake.addDrawing(K('d1'), SAME_DAY);
      fake.drawings[0].tenants = [TID, 'other'];
      const result = await cleanDrawingVersions(NOW, fake);
      expect(result.deleted).toBe(0);
      expect(keys.every((k) => fake.docs.has(k))).toBe(true);
    });

    it.each(['short', 'abcdefghij-klmnopqrs', 'abcdefghij/klmnopqrs', 'abcdefghij..lmnopqrs', 'drawing-image-xxxxxx'])(
      'skips a drawing whose key is no auto-id (%s)', async (okey) => {
        const fake = new Fake();
        const keys = fake.addDrawing(okey, SAME_DAY);
        const result = await cleanDrawingVersions(NOW, fake);
        expect(result.deleted).toBe(0);
        expect(keys.every((k) => fake.docs.has(k))).toBe(true);
        expect(fake.log).toEqual([]);
      });

    it('skips a version time that is not the ISO form a save writes', async () => {
      const fake = new Fake();
      fake.addDrawing(K('d1'), ['2026-11-20T08:00:00Z', '2026-11-20T09:00:00.000Z']);
      expect((await cleanDrawingVersions(NOW, fake)).deleted).toBe(0);
    });

    it('keeps the files a thinned version shares with a kept one (same save time)', async () => {
      const fake = new Fake();
      const keys = fake.addDrawing(K('d1'), TWO_DAYS);
      // v0 claims the save time of v1: both compute the same files, one of the two is kept
      const v0 = fake.docs.get(keys[0]) as VersionRow;
      v0.version = TWO_DAYS[1];
      v0.fullPath = base(K('d1'), TWO_DAYS[1]) + '.okrdraw.json';
      const result = await cleanDrawingVersions(NOW, fake);
      expect(result.deleted).toBe(2);   // v2 and one of v0 / v1
      expect([keys[0], keys[1]].filter((k) => fake.docs.has(k))).toHaveLength(1);
      for (const ext of ['.okrdraw.json', '.svg', '.png']) expect(fake.files.has(base(K('d1'), TWO_DAYS[1]) + ext)).toBe(true);
      for (const ext of ['.okrdraw.json', '.svg', '.png']) expect(fake.files.has(base(K('d1'), TWO_DAYS[2]) + ext)).toBe(false);
    });

    it('keeps the files of the drawing\'s current save time', async () => {
      const fake = new Fake();
      const keys = fake.addDrawing(K('d1'), SAME_DAY);
      fake.drawings[0].updatedAt = SAME_DAY[0];   // the pointer time names v0's files
      await cleanDrawingVersions(NOW, fake);
      // listed by updatedAt (still in the window); v0's document goes, its files stay
      expect(fake.docs.has(keys[0])).toBe(false);
      for (const ext of ['.okrdraw.json', '.svg', '.png']) expect(fake.files.has(base(K('d1'), SAME_DAY[0]) + ext)).toBe(true);
    });
  });

  describe('resource bounds', () => {
    it('skips a drawing with a version file over 5 MB, without downloading it', async () => {
      const fake = new Fake();
      const keys = fake.addDrawing(K('d1'), SAME_DAY);
      fake.sizes.set(base(K('d1'), SAME_DAY[2]) + '.okrdraw.json', DRAWING_CLEANUP_MAX_FILE_BYTES + 1);
      const result = await cleanDrawingVersions(NOW, fake, { concurrency: 1 });
      expect(result.deleted).toBe(0);
      expect(keys.every((k) => fake.docs.has(k))).toBe(true);
    });

    it('skips a drawing whose version file size is unknown', async () => {
      const fake = new Fake();
      fake.addDrawing(K('d1'), SAME_DAY);
      fake.files.delete(base(K('d1'), SAME_DAY[1]) + '.okrdraw.json');
      expect((await cleanDrawingVersions(NOW, fake)).deleted).toBe(0);
    });

    it('gives a drawing up with nothing written when the budget runs out before the relink', async () => {
      const fake = new Fake();
      const keys = fake.addDrawing(K('d1'), SAME_DAY);
      fake.nowMs = () => (fake.jsonReads >= SAME_DAY.length ? 10_000_000 : 0);
      const result = await cleanDrawingVersions(NOW, fake);
      expect(fake.jsonReads).toBe(SAME_DAY.length);
      expect(result.deleted).toBe(0);
      expect(fake.log).toEqual([]);
      expect(keys.every((k) => fake.docs.has(k))).toBe(true);
    });

    it('stops reading files once the budget is spent', async () => {
      const fake = new Fake();
      const times = Array.from({ length: 12 }, (_, i) => `2026-11-20T${String(8 + i).padStart(2, '0')}:00:00.000Z`);
      fake.addDrawing(K('d1'), times);
      fake.nowMs = () => (fake.jsonReads >= 1 ? 10_000_000 : 0);
      const result = await cleanDrawingVersions(NOW, fake);
      expect(fake.jsonReads).toBeLessThan(times.length);
      expect(result.deleted).toBe(0);
      expect(fake.log).toEqual([]);
    });

    it('stops walking a chain once the budget is spent', async () => {
      const fake = new Fake();
      fake.addDrawing(K('d1'), SAME_DAY);
      let reads = 0;
      const read = fake.readVersion.bind(fake);
      fake.readVersion = async (key: string) => { reads++; return read(key); };
      fake.nowMs = () => (reads >= 2 ? 10_000_000 : 0);
      const result = await cleanDrawingVersions(NOW, fake);
      expect(reads).toBe(2);
      expect(result.deleted).toBe(0);
    });

    it('runs with a 60 s budget', () => {
      expect(DRAWING_CLEANUP_BUDGET_MS).toBe(60_000);
    });
  });
});
