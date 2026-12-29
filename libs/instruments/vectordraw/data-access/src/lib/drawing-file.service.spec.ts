import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@angular/core')>();
  return { ...actual, inject: vi.fn() };
});
vi.mock('firebase/firestore', () => ({ doc: (_db: unknown, path: string) => path }));
vi.mock('@okr/shared-config', () => ({
  ENV: 'ENV', activeFirebaseApp: () => ({ options: { storageBucket: 'okr-bucket' } }), getBkStorage: () => 'storage',
}));
/** Storage reads of the SDK (`getBytes`): set per world from its files. */
const getBytes = vi.fn<(path: string, max?: number) => Promise<ArrayBuffer>>();
vi.mock('firebase/storage', () => ({
  ref: (_storage: unknown, path: string) => path,
  getBytes: (path: string, max?: number) => getBytes(path, max),
}));
const callable = vi.fn();
const httpsCallable = vi.fn<(fns: unknown, name: string) => typeof callable>(() => callable);
vi.mock('firebase/functions', () => ({
  getFunctions: (app: unknown, region: string) => ({ app, region }),
  httpsCallable: (fns: unknown, name: string) => httpsCallable(fns, name),
}));
vi.mock('@okr/shared-data-access', () => ({ FirestoreService: class {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class {} }));
vi.mock('@okr/avatar-data-access', () => ({ UploadService: class {} }));
vi.mock('@okr/content-document-util', () => ({
  // stand-in for the SHA-256 of the file content: equal content → equal key, as in production
  buildDocumentModel: async (file: File, tenantId: string, fullPath: string, url: string, currentUser?: { personKey: string }) => {
    const hash = 'h' + simpleHash(await readText(file));
    return {
      okey: hash, hash, fullPath, url, title: file.name, mimeType: file.type, size: file.size, source: 'storage',
      authorKey: currentUser?.personKey ?? '',
      tenants: [tenantId], isArchived: false, folderKeys: [], renderings: [], priorVersionKey: '', type: '',
    };
  },
  getDocumentIndex: () => 'idx',
}));

/** jsdom's Blob has no text(). */
function readText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

function simpleHash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(16);
}

import { inject } from '@angular/core';
import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { UploadService } from '@okr/avatar-data-access';
import { DocumentModel, DrawingModel, FolderModel, UserModel } from '@okr/shared-models';
import { createEmptyDrawingDocument, DRAWING_INLINE_IMAGES_MAX_BYTES, DrawingDocument } from '@okr/instruments-vectordraw-util';

import { DRAWING_IMAGES_TOO_LARGE, DRAWING_STALE_BASE, DRAWINGS_FOLDER_MISSING, DrawingFileService, drawingSvgPath } from './drawing-file.service';

type Data = Record<string, unknown>;

/** In-memory Firestore + Storage. `events` records every write in the order it happened. */
function makeWorld() {
  const db: Record<string, Data> = {};
  const files: Record<string, string> = {};   // download url → file text
  const events: string[] = [];
  const deleted: string[] = [];
  /** runs during the upload, i.e. between the pre-read and the transaction */
  const hooks: { onUpload?: () => void } = {};

  const fs = {
    firestore: {},
    readModelOnce: vi.fn(async (coll: string, key: string) => {
      const d = db[`${coll}/${key}`];
      return d ? { ...d, okey: key } : undefined;
    }),
    readObjectStrict: vi.fn(async (path: string): Promise<Data | null> => db[path] ?? null),
    // as FirestoreService.createModel with a caller-chosen key: refuses (undefined) when the doc exists
    createModel: vi.fn(async (coll: string, model: Data) => {
      const key = model['okey'] as string;
      if (!key) throw new Error('test: the folder must be created with a fixed key');
      if (`${coll}/${key}` in db) return undefined;
      const rest = { ...model };
      delete rest['okey'];
      db[`${coll}/${key}`] = rest;
      events.push(`create ${coll}/${key}`);
      return key;
    }),
    runTransactionWithRetry: vi.fn(async (_ctx: string, fn: (tx: unknown) => Promise<void>) => {
      const pending: (() => void)[] = [];
      await fn({
        get: async (path: string) => ({ exists: () => path in db, data: () => db[path] }),
        set: (path: string, data: Data) => { events.push(`set ${path}`); pending.push(() => { db[path] = { ...data }; }); },
        update: (path: string, data: Data) => {
          events.push(`update ${path} ${Object.keys(data).sort().join(',')}`);
          pending.push(() => { db[path] = { ...db[path], ...data }; });
        },
      });
      pending.forEach((p) => p());
    }),
  };
  const upload = {
    uploadFiles: vi.fn(),   // the modal path: must never be used for a version
    uploadFilesQuietly: vi.fn(async (entries: { file: File; fullPath: string }[]) => {
      events.push(`upload ${entries.map((e) => e.fullPath.split('.').slice(1).join('.')).join('+')}`);
      hooks.onUpload?.();
      return Promise.all(entries.map(async (e) => {
        const url = storageUrl(e.fullPath);
        files[url] = await readText(e.file);
        return url;
      }));
    }),
    fileExistsQuietly: vi.fn(async (path: string) => storageUrl(path) in files),
    deleteFilesQuietly: vi.fn(async (paths: string[]) => {
      deleted.push(...paths);
    }),
  };
  const i18n = { translateAll: (keys: Record<string, string>) => Object.fromEntries(Object.keys(keys).map((k) => [k, () => k])) };
  const deps = new Map<unknown, unknown>([[ENV, { tenantId: 'scs', services: { imgixBaseUrl: 'https://okr.imgix.net' } }], [FirestoreService, fs], [UploadService, upload], [I18nService, i18n]]);
  const newService = () => {
    (inject as ReturnType<typeof vi.fn>).mockImplementation((token: unknown) => deps.get(token));
    return new DrawingFileService();
  };
  getBytes.mockReset();
  getBytes.mockImplementation(async (path: string, max?: number) => {
    const text = files[storageUrl(path)];
    if (text === undefined) throw Object.assign(new Error('not found'), { code: 'storage/object-not-found' });
    const bytes = new TextEncoder().encode(text);
    return (max === undefined ? bytes : bytes.slice(0, max)).buffer as ArrayBuffer;
  });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (
    url in files ? { ok: true, json: async () => JSON.parse(files[url]) } : { ok: false, status: 404, json: async () => ({}) }
  )));
  return { db, files, events, deleted, hooks, fs, upload, newService };
}

type World = ReturnType<typeof makeWorld>;

/** Download URL of a Storage object in the test bucket, as Firebase builds it. */
function storageUrl(path: string): string {
  return `https://firebasestorage.googleapis.com/v0/b/okr-bucket/o/${encodeURIComponent(path)}?alt=media&token=t`;
}

/** The object path inside a test download URL. */
function objectPathOf(url: string): string {
  return decodeURIComponent(url.split('/o/')[1]?.split('?')[0] ?? url);
}

function content(objects: unknown[] = []): DrawingDocument {
  const d = createEmptyDrawingDocument();
  d.fabric = { version: '6.9.1', objects };
  return d;
}

function drawing(key: string, documentKey = ''): DrawingModel {
  return Object.assign(new DrawingModel('scs'), { okey: key, name: `Plan ${key}`, documentKey });
}

let seedCounter = 0;

/** Seeds a stored version of drawing d1 (doc + file) and returns its key. */
function seedVersion(w: World, key: string, doc: DrawingDocument, extra: Data = {}): string {
  // a real version path carries the save time (colons and dots made dashes); one distinct second per seeded key
  const second = String(seedCounter++ % 60).padStart(2, '0');
  const fullPath = `tenant/scs/document/d1-2026-01-01T00-00-${second}-000Z.okrdraw.json`;
  const url = storageUrl(fullPath);
  w.files[url] = JSON.stringify(doc);
  w.db[`docs/${key}`] = {
    tenants: ['scs'], isArchived: false, url, fullPath, type: 'drawing', priorVersionKey: '', folderKeys: ['scs-drawings'], ...extra,
  };
  return key;
}

const EDITOR = { okey: 'u7', personKey: 'p7' } as UserModel;

function seedDrawing(w: World, d: DrawingModel, versionCount = 1): void {
  const rest: Data = { ...d, versionCount };
  delete rest['okey'];
  w.db[`drawings/${d.okey}`] = rest;
}

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect/></svg>';
const PNG = new Blob(['png-bytes'], { type: 'image/png' });

describe('drawingSvgPath', () => {
  it('is the version prefix plus the save time with : and . made -, ending .svg', () => {
    expect(drawingSvgPath('scs', 'd1', '2026-12-22T10:11:12.345Z')).toBe('tenant/scs/document/d1-2026-12-22T10-11-12-345Z.svg');
  });
});

describe('DrawingFileService.saveVersion', () => {
  let w: World;
  beforeEach(() => {
    w = makeWorld();
  });

  it('writes upload → document → drawing pointer → archive previous, in that order', async () => {
    seedVersion(w, 'v1', content());
    seedDrawing(w, drawing('d1', 'v1'));
    const service = w.newService();

    const key = await service.saveVersion(drawing('d1', 'v1'), content([{ type: 'rect' }]), SVG, PNG, EDITOR);

    const writes = w.events.filter((e) => !e.startsWith('create folders/'));
    expect(writes).toEqual([
      'upload okrdraw.json+svg+png',
      `set docs/${key}`,
      'update drawings/d1 documentKey,height,updatedAt,updatedBy,versionCount,width',
      'update docs/v1 isArchived',
    ]);
    expect(w.db['docs/v1']['isArchived']).toBe(true);
    expect(w.db['drawings/d1']['documentKey']).toBe(key);
  });

  it('takes the page size of the saved content over to the drawing (landscape → portrait)', async () => {
    seedVersion(w, 'v1', content());
    seedDrawing(w, drawing('d1', 'v1'));
    await w.newService().saveVersion(drawing('d1', 'v1'), { ...content(), width: 900, height: 1600 }, SVG, PNG, EDITOR);
    expect(w.db['drawings/d1']).toMatchObject({ width: 900, height: 1600 });
  });

  it('creates no new version when the content hash equals the current document', async () => {
    seedVersion(w, 'v1', { ...content([{ type: 'rect' }]), meta: { drawingKey: 'd1', savedAt: '2026-12-01T00:00:00.000Z' } });
    seedDrawing(w, drawing('d1', 'v1'));
    const service = w.newService();

    const key = await service.saveVersion(drawing('d1', 'v1'), content([{ type: 'rect' }]), SVG, PNG, EDITOR);

    expect(key).toBe('v1');
    expect(w.upload.uploadFiles).not.toHaveBeenCalled();
    expect(w.fs.runTransactionWithRetry).not.toHaveBeenCalled();
  });

  it('links priorVersionKey to the CURRENT documentKey read at save time, not the one the editor opened', async () => {
    seedVersion(w, 'v1', content(), { isArchived: true });
    seedVersion(w, 'v2', content([{ type: 'circle' }]), { priorVersionKey: 'v1' });
    seedDrawing(w, drawing('d1', 'v2'), 2);
    const service = w.newService();

    // the editor still holds the drawing as it was when opened (documentKey 'v1')
    const key = await service.saveVersion(drawing('d1', 'v1'), content([{ type: 'rect' }]), SVG, PNG, EDITOR);

    expect(w.db[`docs/${key}`]['priorVersionKey']).toBe('v2');
    expect(w.db['docs/v2']['isArchived']).toBe(true);
    expect(w.events).not.toContain('update docs/v1 isArchived');
    expect(w.db['drawings/d1']['versionCount']).toBe(3);
  });

  it('reads the drawing inside the transaction, so two saves chain one after the other', async () => {
    seedVersion(w, 'v1', content());
    seedDrawing(w, drawing('d1', 'v1'));
    const service = w.newService();

    const a = await service.saveVersion(drawing('d1', 'v1'), content([{ type: 'a' }]), SVG, PNG, EDITOR);
    const b = await service.saveVersion(drawing('d1', 'v1'), content([{ type: 'b' }]), SVG, PNG, EDITOR);

    expect(w.db[`docs/${a}`]['priorVersionKey']).toBe('v1');
    expect(w.db[`docs/${b}`]['priorVersionKey']).toBe(a);
    expect(w.db[`docs/${a}`]['isArchived']).toBe(true);
    expect(w.db['drawings/d1']['documentKey']).toBe(b);
  });

  it('creates the drawings folder only once per tenant, under the fixed key <tenant>-drawings', async () => {
    const service = w.newService();
    const [k1, k2] = await Promise.all([service.ensureDrawingsFolder('scs'), service.ensureDrawingsFolder('scs')]);
    const k3 = await service.ensureDrawingsFolder('scs');
    // a second device (fresh service) reads it by key instead of creating another one
    const k4 = await w.newService().ensureDrawingsFolder('scs');

    expect([k1, k2, k3, k4]).toEqual(['scs-drawings', 'scs-drawings', 'scs-drawings', 'scs-drawings']);
    expect(w.fs.createModel).toHaveBeenCalledTimes(1);
    const [coll, folder] = w.fs.createModel.mock.calls[0] as unknown as [string, FolderModel];
    expect(coll).toBe('folders');
    expect(folder).toMatchObject({ okey: 'scs-drawings', name: 'drawings', tenants: ['scs'], ownerKey: '', membersMayUpload: true });
  });

  it('a member whose create is refused gets a friendly i18n message, not a technical error', async () => {
    const service = w.newService();
    w.fs.createModel.mockResolvedValueOnce(undefined);   // permission-denied: createModel answers undefined
    await expect(service.ensureDrawingsFolder('scs')).rejects.toThrow(DRAWINGS_FOLDER_MISSING);
    expect(DRAWINGS_FOLDER_MISSING).toBe('@instruments/vectordraw/data-access.folder.missing');
  });

  it('S2: a folder another member named «drawings» is never picked up', async () => {
    w.db['folders/random123'] = { name: 'drawings', tenants: ['scs'], isArchived: false, ownerKey: 'pX' };
    expect(await w.newService().ensureDrawingsFolder('scs')).toBe('scs-drawings');
  });

  it('S2: refuses a squatted <tenant>-drawings folder owned by a member', async () => {
    w.db['folders/scs-drawings'] = { name: 'drawings', tenants: ['scs'], isArchived: false, ownerKey: 'pX' };
    await expect(w.newService().ensureDrawingsFolder('scs')).rejects.toThrow(/not the drawings folder/);
    expect(w.fs.createModel).not.toHaveBeenCalled();
  });

  it('uses the folder another device created between the read and the create', async () => {
    const service = w.newService();
    w.fs.readObjectStrict.mockImplementationOnce(async () => {
      w.db['folders/scs-drawings'] = { name: 'drawings', tenants: ['scs'], isArchived: false, ownerKey: '' };
      return null;   // our read saw nothing yet
    });
    expect(await service.ensureDrawingsFolder('scs')).toBe('scs-drawings');
  });

  it('tries again after a failed folder lookup', async () => {
    const service = w.newService();
    w.fs.readObjectStrict.mockRejectedValueOnce(new Error('offline'));
    await expect(service.ensureDrawingsFolder('scs')).rejects.toThrow('offline');
    expect(await service.ensureDrawingsFolder('scs')).toBe('scs-drawings');
  });

  it('stores type "drawing", folderKeys [drawingsFolder], SVG + PNG renderings', async () => {
    seedDrawing(w, drawing('d1'), 0);
    const service = w.newService();

    const key = await service.saveVersion(drawing('d1'), content([{ type: 'rect' }]), SVG, PNG, EDITOR);
    const folderKey = await service.ensureDrawingsFolder('scs');
    const stored = w.db[`docs/${key}`] as unknown as DocumentModel;

    expect(stored.type).toBe('drawing');
    expect(stored.folderKeys).toEqual([folderKey]);
    expect(stored.title).toBe('Plan d1');
    expect(stored.mimeType).toBe('application/json');
    expect(stored.priorVersionKey).toBe('');
    expect(stored.isArchived).toBe(false);
    expect(stored.tenants).toEqual(['scs']);
    expect(stored.fullPath).toMatch(/^tenant\/scs\/document\/d1-[0-9T-]+Z\.okrdraw\.json$/);
    expect(stored.renderings.map((r) => [r.format, r.mimeType])).toEqual([['svg', 'image/svg+xml'], ['png', 'image/png']]);
    expect(stored.renderings[0].fullPath).toBe(stored.fullPath.replace('.okrdraw.json', '.svg'));
    expect(stored.renderings[1].fullPath).toBe(stored.fullPath.replace('.okrdraw.json', '.png'));
    expect('okey' in stored).toBe(false);
    // the SVG rendering re-imports fully editable
    expect(w.files[storageUrl(stored.renderings[0].fullPath)]).toContain('<metadata id="okr-drawing">');
    expect(w.db['drawings/d1']).toMatchObject({ documentKey: key, versionCount: 1 });
  });

  it('records the editor and the time on the drawing pointer', async () => {
    seedDrawing(w, drawing('d1'), 0);
    const service = w.newService();
    await service.saveVersion(drawing('d1'), content([{ type: 'rect' }]), SVG, PNG, EDITOR);
    expect(w.db['drawings/d1']['updatedBy']).toBe('p7');
    expect(w.db['drawings/d1']['updatedAt']).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  it('the drawing\'s updatedAt names its current SVG: drawingSvgPath(tenant, key, updatedAt) is the stored rendition', async () => {
    seedDrawing(w, drawing('d1'), 0);
    const service = w.newService();
    const key = await service.saveVersion(drawing('d1'), content([{ type: 'rect' }]), SVG, PNG, EDITOR);
    const stored = w.db[`docs/${key}`] as unknown as DocumentModel;
    const updatedAt = w.db['drawings/d1']['updatedAt'] as string;
    expect(drawingSvgPath('scs', 'd1', updatedAt)).toBe(stored.renderings?.[0].fullPath);
  });

  it('R9: two different drawings with identical content get two different documents', async () => {
    seedDrawing(w, drawing('d1'), 0);
    seedDrawing(w, drawing('d2'), 0);
    const service = w.newService();

    const k1 = await service.saveVersion(drawing('d1'), content(), SVG, PNG, EDITOR);
    const k2 = await service.saveVersion(drawing('d2'), content(), SVG, PNG, EDITOR);

    expect(k1).not.toBe(k2);
    expect(w.db['drawings/d1']['documentKey']).toBe(k1);
    expect(w.db['drawings/d2']['documentKey']).toBe(k2);
  });

  it('R9: restoring a version whose content equals an older archived version creates a NEW document', async () => {
    const old = content([{ type: 'old' }]);
    seedVersion(w, 'v1', { ...old, meta: { drawingKey: 'd1', savedAt: '2026-12-01T00:00:00.000Z' } }, { isArchived: true });
    seedVersion(w, 'v2', content([{ type: 'new' }]), { priorVersionKey: 'v1' });
    seedDrawing(w, drawing('d1', 'v2'), 2);
    const service = w.newService();

    const restored = await service.loadVersion('d1', 'v1');
    const key = await service.saveVersion(drawing('d1', 'v2'), restored, SVG, PNG, EDITOR, { restoredFrom: 'v1' });

    expect(key).not.toBe('v1');
    expect(key).not.toBe('v2');
    expect(w.db[`docs/${key}`]).toMatchObject({ notes: 'restoredFrom:v1', priorVersionKey: 'v2', isArchived: false });
    expect(w.db['docs/v1']['isArchived']).toBe(true);   // the old document is left as it was
    expect(w.db['docs/v2']['isArchived']).toBe(true);
  });

  it('stores meta { drawingKey, savedAt } in the file, and nothing in the payload depends on it', async () => {
    seedDrawing(w, drawing('d1'), 0);
    const service = w.newService();
    const key = await service.saveVersion(drawing('d1'), content([{ type: 'rect' }]), SVG, PNG, EDITOR);
    const stored = JSON.parse(w.files[w.db[`docs/${key}`]['url'] as string]);
    expect(stored.meta.drawingKey).toBe('d1');
    expect(stored.meta.savedAt).toBe(w.db['drawings/d1']['updatedAt']);
    expect(stored.fabric.objects).toEqual([{ type: 'rect' }]);
  });

  it('never opens the upload modal', async () => {
    seedDrawing(w, drawing('d1'), 0);
    await w.newService().saveVersion(drawing('d1'), content([{ type: 'x' }]), SVG, PNG, EDITOR);
    expect(w.upload.uploadFiles).not.toHaveBeenCalled();
    expect(w.upload.uploadFilesQuietly).toHaveBeenCalledTimes(1);
  });

  it('B: rejects BEFORE uploading when the drawing does not exist', async () => {
    const service = w.newService();
    await expect(service.saveVersion(drawing('ghost'), content([{ type: 'x' }]), SVG, PNG, EDITOR)).rejects.toThrow(/does not exist/);
    expect(w.upload.uploadFilesQuietly).not.toHaveBeenCalled();
    expect(Object.keys(w.db).filter((p) => p.startsWith('docs/'))).toEqual([]);
  });

  it('B/S4: removes the uploaded files when the commit fails and the server confirms no version doc, rethrows the original error', async () => {
    seedDrawing(w, drawing('d1'), 0);
    const service = w.newService();
    const denied = Object.assign(new Error('denied'), { code: 'permission-denied' });
    w.fs.runTransactionWithRetry.mockRejectedValueOnce(denied);
    await expect(service.saveVersion(drawing('d1'), content([{ type: 'x' }]), SVG, PNG, EDITOR)).rejects.toBe(denied);
    expect(w.deleted).toHaveLength(3);
    expect(w.deleted.map((p) => p.split('.').slice(1).join('.'))).toEqual(['okrdraw.json', 'svg', 'png']);
    expect(w.deleted.every((p) => p.startsWith('tenant/scs/document/d1-'))).toBe(true);
  });

  it('S4: a commit that reached the server although the client saw an error counts as saved; files are kept', async () => {
    seedVersion(w, 'v1', content());
    seedDrawing(w, drawing('d1', 'v1'));
    const service = w.newService();
    const real = w.fs.runTransactionWithRetry.getMockImplementation() as (ctx: string, fn: (tx: unknown) => Promise<void>) => Promise<void>;
    w.fs.runTransactionWithRetry.mockImplementationOnce(async (ctx: string, fn: (tx: unknown) => Promise<void>) => {
      await real(ctx, fn);   // committed on the server ...
      throw Object.assign(new Error('network'), { code: 'unavailable' });   // ... but the answer was lost
    });

    const key = await service.saveVersion(drawing('d1', 'v1'), content([{ type: 'x' }]), SVG, PNG, EDITOR);

    expect(w.db['drawings/d1']['documentKey']).toBe(key);
    expect(w.db[`docs/${key}`]).toBeDefined();
    expect(w.deleted).toEqual([]);
    expect(w.fs.readObjectStrict).toHaveBeenCalledWith(`docs/${key}`);
  });

  it('S4: keeps the files and rethrows when the server cannot say whether the commit happened', async () => {
    seedDrawing(w, drawing('d1'), 0);
    const service = w.newService();
    await service.ensureDrawingsFolder('scs');
    const lost = Object.assign(new Error('network'), { code: 'unavailable' });
    w.fs.runTransactionWithRetry.mockRejectedValueOnce(lost);
    w.fs.readObjectStrict.mockRejectedValueOnce(new Error('offline'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(service.saveVersion(drawing('d1'), content([{ type: 'x' }]), SVG, PNG, EDITOR)).rejects.toBe(lost);

    expect(w.deleted).toEqual([]);
    warn.mockRestore();
  });

  it('B: removes the files after a partial upload, and writes nothing to Firestore', async () => {
    seedDrawing(w, drawing('d1'), 0);
    const service = w.newService();
    w.upload.uploadFilesQuietly.mockRejectedValueOnce(new Error('storage/unauthorized'));
    await expect(service.saveVersion(drawing('d1'), content([{ type: 'x' }]), SVG, PNG, EDITOR)).rejects.toThrow('storage/unauthorized');
    expect(w.deleted).toHaveLength(3);
    expect(w.fs.runTransactionWithRetry).not.toHaveBeenCalled();
  });

  it('C: the version document names the editor as author', async () => {
    seedDrawing(w, drawing('d1'), 0);
    const key = await w.newService().saveVersion(drawing('d1'), content([{ type: 'x' }]), SVG, PNG, EDITOR);
    expect(w.db[`docs/${key}`]['authorKey']).toBe('p7');
  });

  it('D: links to the version that became current DURING the upload (read inside the transaction)', async () => {
    seedVersion(w, 'v1', content());
    seedVersion(w, 'v2', content([{ type: 'circle' }]), { priorVersionKey: 'v1' });
    seedDrawing(w, drawing('d1', 'v1'));
    const service = w.newService();
    // another device saves v2 while our files are uploading
    w.hooks.onUpload = () => { w.db['drawings/d1'] = { ...w.db['drawings/d1'], documentKey: 'v2' }; };

    const key = await service.saveVersion(drawing('d1', 'v1'), content([{ type: 'rect' }]), SVG, PNG, EDITOR);

    expect(w.db[`docs/${key}`]['priorVersionKey']).toBe('v2');
    expect(w.db['docs/v2']['isArchived']).toBe(true);
    expect(w.db['docs/v1']['isArchived']).toBe(false);
  });

  describe('R24: base key', () => {
    it('writes on the version the editor loaded', async () => {
      seedVersion(w, 'v1', content());
      seedDrawing(w, drawing('d1', 'v1'));
      const key = await w.newService().saveVersion(drawing('d1', 'v1'), content([{ type: 'rect' }]), SVG, PNG, EDITOR, { baseKey: 'v1' });
      expect(w.db['drawings/d1']['documentKey']).toBe(key);
    });

    it('writes and uploads nothing when the server already points at another version', async () => {
      seedVersion(w, 'v1', content());
      seedVersion(w, 'v2', content([{ type: 'circle' }]), { priorVersionKey: 'v1' });
      seedDrawing(w, drawing('d1', 'v2'));
      const before = JSON.stringify(w.db);

      // the editor still believes v1 is current (offline copy / cached snapshot)
      await expect(w.newService().saveVersion(drawing('d1', 'v1'), content([{ type: 'rect' }]), SVG, PNG, EDITOR, { baseKey: 'v1' }))
        .rejects.toThrow(DRAWING_STALE_BASE);
      expect(JSON.stringify(w.db)).toBe(before);
      expect(w.events.filter((e) => !e.startsWith('create folders/'))).toEqual([]);
    });

    it('writes nothing and removes its files when another version lands during the upload (transaction check)', async () => {
      seedVersion(w, 'v1', content());
      seedVersion(w, 'v2', content([{ type: 'circle' }]), { priorVersionKey: 'v1' });
      seedDrawing(w, drawing('d1', 'v1'));
      w.hooks.onUpload = () => { w.db['drawings/d1'] = { ...w.db['drawings/d1'], documentKey: 'v2' }; };
      const docsBefore = Object.keys(w.db).filter((k) => k.startsWith('docs/')).sort();

      await expect(w.newService().saveVersion(drawing('d1', 'v1'), content([{ type: 'rect' }]), SVG, PNG, EDITOR, { baseKey: 'v1' }))
        .rejects.toThrow(DRAWING_STALE_BASE);
      expect(Object.keys(w.db).filter((k) => k.startsWith('docs/')).sort()).toEqual(docsBefore);
      expect(w.db['drawings/d1']['documentKey']).toBe('v2');
      expect(w.db['docs/v2']['isArchived']).toBe(false);
      expect(w.events.some((e) => e.startsWith('set ') || e.startsWith('update '))).toBe(false);
      expect(w.deleted).toHaveLength(3);
      // no «did it commit?» read of the version document: it cannot have
      expect(w.fs.readObjectStrict.mock.calls.filter(([path]) => path.startsWith('docs/'))).toEqual([]);
    });

    it('a first save (base \'\') is stale once another device saved the first version', async () => {
      seedVersion(w, 'v1', content([{ type: 'circle' }]));
      seedDrawing(w, drawing('d1', 'v1'));
      await expect(w.newService().saveVersion(drawing('d1', ''), content([{ type: 'rect' }]), SVG, PNG, EDITOR, { baseKey: '' }))
        .rejects.toThrow(DRAWING_STALE_BASE);
    });

    it('content equal to the newer server version writes nothing and returns that version', async () => {
      seedVersion(w, 'v1', content());
      seedVersion(w, 'v2', content([{ type: 'circle' }]), { priorVersionKey: 'v1' });
      seedDrawing(w, drawing('d1', 'v2'));
      const key = await w.newService().saveVersion(drawing('d1', 'v1'), content([{ type: 'circle' }]), SVG, PNG, EDITOR, { baseKey: 'v1' });
      expect(key).toBe('v2');
      expect(w.events).toEqual([]);
    });
  });

  it.each([
    ['a document that is not a drawing version', { type: 'invoice' }],
    ['a version of another drawing', { fullPath: 'tenant/scs/document/d9-2026.okrdraw.json' }],
    ['a file of another tenant', { fullPath: 'tenant/xyz/document/d1-2026.okrdraw.json' }],
  ])('F: neither links nor archives %s the drawing points at', async (_label, extra) => {
    seedVersion(w, 'foreign', content([{ type: 'circle' }]), extra);
    seedDrawing(w, drawing('d1', 'foreign'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const key = await w.newService().saveVersion(drawing('d1', 'foreign'), content([{ type: 'rect' }]), SVG, PNG, EDITOR);

    expect(w.db[`docs/${key}`]['priorVersionKey']).toBe('');
    expect(w.db['docs/foreign']['isArchived']).toBe(false);
    expect(w.db['drawings/d1']['documentKey']).toBe(key);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('DrawingFileService.exportPdf', () => {
  beforeEach(() => {
    callable.mockReset();
    httpsCallable.mockClear();
  });

  it('sends only the drawing key to generateDocument (europe-west6) and returns the PDF url', async () => {
    const w = makeWorld();
    callable.mockResolvedValue({ data: { url: 'https://signed/pdf' } });
    await expect(w.newService().exportPdf('d1')).resolves.toBe('https://signed/pdf');
    expect(httpsCallable).toHaveBeenCalledWith({ app: { options: { storageBucket: 'okr-bucket' } }, region: 'europe-west6' }, 'generateDocument');
    expect(callable).toHaveBeenCalledWith({ drawingKey: 'd1', options: { storageMode: 'ephemeral' } });
  });

  it('rejects when the function answers without a url, and passes a function error on', async () => {
    const w = makeWorld();
    callable.mockResolvedValueOnce({ data: {} });
    await expect(w.newService().exportPdf('d1')).rejects.toThrow(/no url/);
    callable.mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'functions/permission-denied' }));
    await expect(w.newService().exportPdf('d1')).rejects.toThrow('denied');
  });
});

describe('DrawingFileService.loadVersion / listVersions', () => {
  it('loads and migrates the native file of a version', async () => {
    const w = makeWorld();
    seedVersion(w, 'v1', content([{ type: 'rect' }]));
    const doc = await w.newService().loadVersion('d1', 'v1');
    expect(doc.format).toBe('okr-drawing');
    expect(doc.fabric.objects).toEqual([{ type: 'rect' }]);
  });

  it('rejects an unknown version', async () => {
    const w = makeWorld();
    await expect(w.newService().loadVersion('d1', 'nope')).rejects.toThrow();
  });

  it('rejects a record that is not a version of this drawing, before fetching anything', async () => {
    const w = makeWorld();
    seedVersion(w, 'v1', content());
    seedVersion(w, 'vType', content(), { type: 'other' });
    seedVersion(w, 'vElse', content(), { fullPath: 'tenant/scs/document/d2-vElse.okrdraw.json' });
    const service = w.newService();
    await expect(service.loadVersion('d2', 'v1')).rejects.toThrow(/not a version of drawing d2/);
    await expect(service.loadVersion('d1', 'vType')).rejects.toThrow(/not a version/);
    await expect(service.loadVersion('d1', 'vElse')).rejects.toThrow(/not a version/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects a record whose url is not the Storage download url of its own fullPath, and never fetches', async () => {
    const w = makeWorld();
    const key = seedVersion(w, 'vEvil', content());
    const good = w.db[`docs/${key}`] as { url: string; fullPath: string };
    const other = storageUrl('tenant/scs/document/d1-2026-01-01T00-00-59-999Z.okrdraw.json');
    const service = w.newService();
    for (const url of [
      'https://evil.example.com/v0/b/okr-bucket/o/' + encodeURIComponent(good.fullPath),
      good.url.replace('https://', 'http://'),
      good.url.replace('/okr-bucket/', '/other-bucket/'),
      other,
      good.url.replace('firebasestorage.googleapis.com', 'firebasestorage.googleapis.com.evil.com'),
      'not a url',
    ]) {
      w.db[`docs/${key}`] = { ...good, url };
      await expect(service.loadVersion('d1', key)).rejects.toThrow(/not a version of drawing d1/);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('walks priorVersionKey from the current version, newest first, and stops at a cycle', async () => {
    const w = makeWorld();
    seedVersion(w, 'v1', content(), { priorVersionKey: 'v3' });   // corrupt link back to v3
    seedVersion(w, 'v2', content(), { priorVersionKey: 'v1' });
    seedVersion(w, 'v3', content(), { priorVersionKey: 'v2' });
    const versions = await w.newService().listVersions(drawing('d1', 'v3'));
    expect(versions.map((v) => v.okey)).toEqual(['v3', 'v2', 'v1']);
  });

  it('returns no versions for a drawing that was never saved', async () => {
    const w = makeWorld();
    expect(await w.newService().listVersions(drawing('d1'))).toEqual([]);
  });
});

describe('DrawingFileService.uploadImage', () => {
  it('uploads a picture into the drawings folder under its content hash and returns its imgix URL', async () => {
    const w = makeWorld();
    const url = await w.newService().uploadImage(new File(['pic'], 'Foto.png', { type: 'image/png' }), EDITOR);

    const path = url.replace('https://okr.imgix.net/', '');
    expect(path).toMatch(/^tenant\/scs\/document\/drawing-image-h[0-9a-f]+\.png$/);
    const key = path.substring(path.lastIndexOf('-') + 1).replace('.png', '');
    expect(w.db[`docs/${key}`]).toMatchObject({ fullPath: path, folderKeys: ['scs-drawings'], authorKey: 'p7', title: 'Foto.png' });
    expect(w.upload.uploadFiles).not.toHaveBeenCalled();
  });

  it('places the same picture again without uploading or creating anything (no overwrite, no DocumentExistsError)', async () => {
    const w = makeWorld();
    const service = w.newService();
    const a = await service.uploadImage(new File(['pic'], 'a.png', { type: 'image/png' }), EDITOR);
    const docCreates = () => w.fs.createModel.mock.calls.filter(([coll]) => coll === 'docs').length;
    expect(docCreates()).toBe(1);
    const b = await service.uploadImage(new File(['pic'], 'b.png', { type: 'image/png' }), EDITOR);
    expect(b).toBe(a);
    expect(w.upload.uploadFilesQuietly).toHaveBeenCalledTimes(1);
    expect(docCreates()).toBe(1);
  });

  it('creates no document when one with the same content exists already, readable or not', async () => {
    const w = makeWorld();
    const service = w.newService();
    w.fs.readObjectStrict.mockImplementation(async (path: string) => {
      if (path.startsWith('docs/')) throw new Error('permission-denied');   // another tenant's copy
      return w.db[path] ?? null;
    });
    const url = await service.uploadImage(new File(['pic'], 'a.png', { type: 'image/png' }), EDITOR);
    expect(url).toContain('drawing-image-');
    expect(w.fs.createModel.mock.calls.filter(([coll]) => coll === 'docs')).toEqual([]);
  });

  it('refuses anything the canvas cannot show as a picture, before uploading', async () => {
    const w = makeWorld();
    await expect(w.newService().uploadImage(new File(['<svg/>'], 'x.svg', { type: 'image/svg+xml' }), EDITOR)).rejects.toThrow();
    expect(w.upload.uploadFilesQuietly).not.toHaveBeenCalled();
  });
});

describe('DrawingFileService.saveVersion with embedded pictures (data: URLs)', () => {
  /** The stored version file of drawing d1 whose name ends with `suffix` ('' when none). */
  function storedFile(w: ReturnType<typeof makeWorld>, suffix: string): string {
    return Object.entries(w.files).find(([u]) => objectPathOf(u).includes('/d1-') && objectPathOf(u).endsWith(suffix))?.[1] ?? '';
  }
  const DATA = 'data:image/png;base64,' + btoa('png-bytes');

  it('uploads each picture once first; the native file keeps the URLs, the SVG carries the picture inline (R20)', async () => {
    const w = makeWorld();
    seedDrawing(w, drawing('d1'));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"><image href="${DATA}"/></svg>`;

    const key = await w.newService().saveVersion(
      drawing('d1'), content([{ type: 'image', src: DATA }, { type: 'group', objects: [{ type: 'image', src: DATA }] }]), svg, PNG, EDITOR,
    );

    expect(w.events.filter((e) => e.startsWith('upload'))).toEqual(['upload png', 'upload okrdraw.json+svg+png']);
    expect(Object.keys(w.files).filter((u) => objectPathOf(u).includes('/d1-')).length).toBe(3);
    const json = storedFile(w, '.okrdraw.json');
    const storedSvg = storedFile(w, '.svg');
    expect(json).not.toContain('data:');
    expect(json).toContain('https://okr.imgix.net/tenant/scs/document/drawing-image-');
    expect(storedSvg).toContain(`<image href="${DATA}"/>`);
    expect(storedSvg).not.toContain('href="https://');
    expect(getBytes).not.toHaveBeenCalled();   // the bytes of a fresh upload are at hand
    expect(w.db[`docs/${key}`]['type']).toBe('drawing');
  });

  it('reads a picture placed earlier from Storage (not imgix) and puts it inline; foreign pictures stay', async () => {
    const w = makeWorld();
    seedDrawing(w, drawing('d1'));
    const picturePath = 'tenant/scs/document/drawing-image-old1.png';
    w.files[storageUrl(picturePath)] = 'old-png';
    const own = `https://okr.imgix.net/${picturePath}`;
    const other = 'https://okr.imgix.net/tenant/other/document/drawing-image-x.png';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"><image href="${own}"/><image href="${other}"/></svg>`;

    await w.newService().saveVersion(drawing('d1'), content([{ type: 'image', src: own }, { type: 'image', src: other }]), svg, PNG, EDITOR);

    const storedSvg = storedFile(w, '.svg');
    expect(storedSvg).toContain(`<image href="data:image/png;base64,${btoa('old-png')}"/>`);
    expect(storedSvg).toContain(`<image href="${other}"/>`);
    expect(getBytes).toHaveBeenCalledWith(picturePath, expect.any(Number));
    const json = storedFile(w, '.okrdraw.json');
    expect(json).toContain(own);
  });

  it('writes nothing when the pictures are too large to carry inline', async () => {
    const w = makeWorld();
    seedDrawing(w, drawing('d1'));
    const own = 'https://okr.imgix.net/tenant/scs/document/drawing-image-big.png';
    getBytes.mockImplementation(async (_path: string, max?: number) => new Uint8Array(max ?? 0).buffer);

    await expect(w.newService().saveVersion(drawing('d1'), content([{ type: 'image', src: own }]),
      `<svg xmlns="http://www.w3.org/2000/svg"><image href="${own}"/></svg>`, PNG, EDITOR)).rejects.toThrow(DRAWING_IMAGES_TOO_LARGE);
    expect(getBytes).toHaveBeenCalledWith('tenant/scs/document/drawing-image-big.png', DRAWING_INLINE_IMAGES_MAX_BYTES + 1);
    expect(w.upload.uploadFilesQuietly).not.toHaveBeenCalled();
    expect(w.fs.runTransactionWithRetry).not.toHaveBeenCalled();
  });

  it('counts a picture at every place it is used: one small picture repeated many times writes nothing', async () => {
    const w = makeWorld();
    seedDrawing(w, drawing('d1'));
    const own = 'https://okr.imgix.net/tenant/scs/document/drawing-image-small.png';
    getBytes.mockImplementation(async () => new Uint8Array(1024 * 1024).buffer);   // 1 MB, far below the 15 MB byte cap
    const svg = `<svg xmlns="http://www.w3.org/2000/svg">${`<image href="${own}"/>`.repeat(30)}</svg>`;

    await expect(w.newService().saveVersion(drawing('d1'), content([{ type: 'image', src: own }]), svg, PNG, EDITOR))
      .rejects.toThrow(DRAWING_IMAGES_TOO_LARGE);
    expect(getBytes).toHaveBeenCalledTimes(1);
    expect(w.upload.uploadFilesQuietly).not.toHaveBeenCalled();

    const once = `<svg xmlns="http://www.w3.org/2000/svg"><image href="${own}"/></svg>`;
    await expect(w.newService().inlinePictures(once)).resolves.toContain('data:image/png;base64,');
  });

  it('refuses more distinct pictures than the cap before reading any', async () => {
    const w = makeWorld();
    const svg = Array.from({ length: 201 }, (_, i) => `<image href="https://okr.imgix.net/tenant/scs/document/drawing-image-p${i}.png"/>`).join('');
    await expect(w.newService().inlinePictures(`<svg>${svg}</svg>`)).rejects.toThrow(DRAWING_IMAGES_TOO_LARGE);
    expect(getBytes).not.toHaveBeenCalled();
  });

  it('fails visibly and writes nothing when a picture cannot be uploaded', async () => {
    const w = makeWorld();
    seedDrawing(w, drawing('d1'));
    w.upload.uploadFilesQuietly.mockRejectedValueOnce(new Error('storage/unauthorized'));

    await expect(w.newService().saveVersion(drawing('d1'), content([{ type: 'image', src: DATA }]), SVG, PNG, EDITOR))
      .rejects.toThrow('storage/unauthorized');
    expect(w.fs.runTransactionWithRetry).not.toHaveBeenCalled();
    expect(w.upload.uploadFilesQuietly).toHaveBeenCalledTimes(1);   // the version files were never uploaded
  });
});
