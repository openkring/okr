import { Injector, runInInjectionContext } from '@angular/core';
import { BehaviorSubject, Observable, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const holder = vi.hoisted(() => ({
  auth: undefined as unknown as { asObservable(): unknown },
  native: true,
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => holder.native },
}));
vi.mock('rxfire/auth', () => ({
  authState: () => holder.auth.asObservable(),
}));
vi.mock('firebase/storage', () => ({
  ref: (_storage: unknown, path: string) => ({ path }),
  getDownloadURL: async (r: { path: string }) => `https://storage/${r.path}`,
}));
vi.mock('@okr/shared-config', async () => {
  const { InjectionToken } = await import('@angular/core');
  return {
    ENV: new InjectionToken('ENV'),
    STORAGE: new InjectionToken('STORAGE'),
    AUTH: new InjectionToken('AUTH'),
  };
});
vi.mock('@okr/shared-data-access', () => ({ FirestoreService: class FirestoreService {} }));

import { AUTH, ENV, STORAGE } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { DocumentCollection, DocumentModel, FolderCollection, FolderModel } from '@okr/shared-models';

import { OFFLINE_FILE_STORE, OfflineConnection, OfflineFileStore } from './offline-file.store';
import { OfflineFolderService } from './offline-folder.service';

type Answer<T> = { items: T[]; fromCache: boolean; failed?: boolean };

class FakeStore implements OfflineFileStore {
  public appIdValue: string | undefined = 'org.bkaiser.kring';
  public calls: string[] = [];
  public files = new Map<string, string>();
  public downloads = 0;
  public failDownloadOf: string | undefined;
  /** simulates a failed rename: the old final file is already deleted when download throws */
  public loseFinalOnFail = false;
  public urls: string[] = [];
  public conn: OfflineConnection = 'wifi';
  public free = 50 * 1024 * 1024 * 1024;
  public connListeners: ((c: OfflineConnection) => void)[] = [];
  /** runs while a download is in flight, before its file lands */
  public whileLoading: (() => Promise<void>) | undefined;

  public async appId(): Promise<string | undefined> { this.calls.push('appId'); return this.appIdValue; }
  public async readText(area: string, file: string): Promise<string | undefined> {
    this.calls.push('readText');
    return this.files.get(`${area}/${file}`);
  }
  public async writeText(area: string, file: string, text: string): Promise<void> {
    this.calls.push('writeText');
    this.files.set(`${area}/${file}`, text);
  }
  public async download(url: string, area: string, file: string): Promise<number> {
    this.calls.push('download');
    this.urls.push(url);
    if (this.failDownloadOf && url.includes(`/${this.failDownloadOf}.`)) {
      if (this.loseFinalOnFail) this.files.delete(`${area}/${file}`);
      throw new Error('fetch failed');
    }
    const hook = this.whileLoading;
    this.whileLoading = undefined;
    if (hook) await hook();
    this.downloads++;
    this.files.set(`${area}/${file}`, url);
    return 100;
  }
  public async remove(area: string, file: string): Promise<void> {
    this.calls.push('remove');
    this.files.delete(`${area}/${file}`);
  }
  public async list(area: string, dir: string): Promise<string[]> {
    this.calls.push('list');
    const prefix = `${area}/${dir}/`;
    return [...this.files.keys()].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length));
  }
  public async uri(area: string, file: string): Promise<string> { return `file:///${area}/${file}`; }
  public async freeBytes(): Promise<number> { this.calls.push('freeBytes'); return this.free; }
  public async connection(): Promise<OfflineConnection> { return this.conn; }
  public onConnectionChange(cb: (c: OfflineConnection) => void): () => void {
    this.calls.push('onConnectionChange');
    this.connListeners.push(cb);
    return () => undefined;
  }
  public onResume(): () => void { this.calls.push('onResume'); return () => undefined; }
}

class FakeFirestore {
  public docs: Answer<DocumentModel> = { items: [], fromCache: false };
  public folders: Answer<FolderModel> = { items: [], fromCache: false };
  public reads = 0;
  /** Sets the answer of both reads (items for the documents read, none for folders when omitted). */
  public answer(docs: Answer<DocumentModel>, folders?: Answer<FolderModel>): void {
    this.docs = docs;
    this.folders = folders ?? { items: this.folders.items, fromCache: docs.fromCache, failed: docs.failed };
  }
  public searchDataWithMeta<T>(collection: string): Observable<{ items: T[]; fromCache: boolean; failed: boolean }> {
    this.reads++;
    const a = (collection === DocumentCollection ? this.docs : collection === FolderCollection ? this.folders : undefined)
      ?? { items: [], fromCache: false };
    return of({ items: a.items as unknown as T[], fromCache: a.fromCache, failed: a.failed ?? false });
  }
}

function doc(okey: string, folderKeys: string[], extra: Partial<DocumentModel> = {}): DocumentModel {
  return {
    okey,
    title: okey,
    fullPath: `tenant/scs/document/${okey}.pdf`,
    url: `https://files/${okey}.pdf`,
    mimeType: 'application/pdf',
    size: 100,
    folderKeys,
    hash: `h-${okey}`,
    dateOfDocLastUpdate: '20261221',
    ...extra,
  } as DocumentModel;
}

function folder(okey: string, parents: string[] = []): FolderModel {
  return { okey, name: `Folder ${okey}`, parents } as FolderModel;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 0));
}

describe('OfflineFolderService', () => {
  let fake: FakeStore;
  let firestore: FakeFirestore;
  let auth: BehaviorSubject<{ uid: string } | null>;
  let svc: OfflineFolderService;

  beforeEach(async () => {
    holder.native = true;
    localStorage.clear();
    fake = new FakeStore();
    firestore = new FakeFirestore();
    firestore.answer({ items: [doc('a', ['f'])], fromCache: false }, { items: [folder('f')], fromCache: false });
    auth = new BehaviorSubject<{ uid: string } | null>({ uid: 'u1' });
    holder.auth = auth;
    const injector = Injector.create({
      providers: [
        { provide: ENV, useValue: { tenantId: 'scs' } },
        { provide: STORAGE, useValue: async () => ({}) },
        { provide: AUTH, useValue: {} },
        { provide: FirestoreService, useValue: firestore },
        { provide: OFFLINE_FILE_STORE, useValue: fake },
      ],
    });
    svc = runInInjectionContext(injector, () => new OfflineFolderService());
  });

  describe('gate', () => {
    it('stays disabled outside the three apps', async () => {
      fake.appIdValue = 'org.bkaiser.scs';
      await svc.start();
      expect(svc.enabled()).toBe(false);
      expect(fake.calls).toEqual(['appId']);
    });

    it('stays disabled on the web, without asking for the app id', async () => {
      holder.native = false;
      await svc.start();
      expect(svc.enabled()).toBe(false);
      expect(fake.calls).toEqual([]);
    });
  });

  describe('enabled', () => {
    beforeEach(async () => {
      await svc.start();
      expect(svc.enabled()).toBe(true);
    });

    it('reads nothing on start, resume or network change while nothing is pinned', async () => {
      await flush();
      await svc.syncAll();
      fake.connListeners.forEach(cb => cb('wifi'));
      await flush();
      expect(firestore.reads).toBe(0);
      await svc.pin('f');
      expect(firestore.reads).toBeGreaterThan(0);
    });

    it('does not store a download that finishes after its folder was unpinned', async () => {
      fake.whileLoading = () => svc.unpin('f');
      await svc.pin('f');
      expect(fake.files.has('offline/scs/u1/files/a.pdf')).toBe(false);
      expect(svc.entry('a')).toBeUndefined();
      expect(svc.pinnedKeys().has('f')).toBe(false);
      const stored = JSON.parse(fake.files.get('offline/scs/u1/index.json') as string);
      expect(stored.documents).toEqual({});
    });

    it('does not store a download that finishes after «Alle entfernen»', async () => {
      fake.whileLoading = () => svc.unpinAll();
      await svc.pin('f');
      expect(fake.files.has('offline/scs/u1/files/a.pdf')).toBe(false);
      expect(svc.entry('a')).toBeUndefined();
    });

    it('does not store a download that finishes after a uid switch', async () => {
      fake.whileLoading = async () => {
        auth.next({ uid: 'u2' });
        await flush();
      };
      await svc.pin('f');
      await flush();
      expect(fake.files.has('offline/scs/u1/files/a.pdf')).toBe(false);
      expect(fake.files.has('offline/scs/u2/files/a.pdf')).toBe(false);
      expect(svc.entry('a')).toBeUndefined();
      const stored = JSON.parse(fake.files.get('offline/scs/u1/index.json') as string);
      expect(stored.documents).toEqual({});
      expect(svc.progress()).toBeUndefined();
    });

    it('removes a same-named replacement that lands after a logout, while the wipe has not reached the index', async () => {
      await svc.pin('f');
      expect(svc.entry('a')).toBeDefined();
      firestore.answer({ items: [doc('a', ['f'], { hash: 'h-new' })], fromCache: false }, { items: [folder('f')], fromCache: false });
      fake.whileLoading = async () => {
        auth.next(null);
        await flush();
      };
      await svc.syncAll();
      await flush();
      expect(fake.files.has('offline/scs/u1/files/a.pdf')).toBe(false);
    });

    it('keeps a same-named replacement that lands after a uid switch while the old area still lists it', async () => {
      await svc.pin('f');
      firestore.answer({ items: [doc('a', ['f'], { hash: 'h-new' })], fromCache: false }, { items: [folder('f')], fromCache: false });
      fake.whileLoading = async () => {
        auth.next({ uid: 'u2' });
        await flush();
      };
      await svc.syncAll();
      await flush();
      expect(fake.files.has('offline/scs/u1/files/a.pdf')).toBe(true);
    });

    it('does not count documents already stored at their current version in the estimate', async () => {
      await svc.pin('f');
      expect(await svc.estimate('f')).toMatchObject({ files: 0, bytes: 0 });
      firestore.answer({ items: [doc('a', ['f'], { hash: 'h-new' })], fromCache: false }, { items: [folder('f')], fromCache: false });
      expect(await svc.estimate('f')).toMatchObject({ files: 1, bytes: 100 });
    });

    it('keeps the names of sub-folders, and the previous ones when a folder is missing from the read', async () => {
      firestore.answer(
        { items: [doc('a', ['f']), doc('b', ['s'])], fromCache: false },
        { items: [folder('f'), folder('s', ['f']), folder('t', ['s'])], fromCache: false },
      );
      await svc.pin('f');
      expect(svc.index().folders['f'].subfolderNames).toEqual({
        s: { name: 'Folder s', parent: 'f' },
        t: { name: 'Folder t', parent: 's' },
      });
      firestore.answer({ items: [doc('a', ['f']), doc('b', ['s'])], fromCache: true }, { items: [folder('f')], fromCache: true });
      await svc.syncAll();
      expect(svc.index().folders['f'].subfolderNames?.['s']).toEqual({ name: 'Folder s', parent: 'f' });
    });

    it('does not carry a pin across a uid switch during the estimate', async () => {
      const free = fake.freeBytes.bind(fake);
      fake.freeBytes = async () => {
        auth.next({ uid: 'u2' });
        await flush();
        return free();
      };
      await svc.pin('f');
      await flush();
      expect(svc.pinnedKeys().has('f')).toBe(false);
      expect(fake.downloads).toBe(0);
      expect(fake.files.has('offline/scs/u2/index.json')).toBe(false);
    });

    it('pins and downloads into offline/<tenant>/<uid>', async () => {
      await svc.pin('f');
      expect(fake.files.has('offline/scs/u1/files/a.pdf')).toBe(true);
      expect(svc.index().folders['f'].documents).toEqual(['a']);
      expect(svc.pinnedKeys().has('f')).toBe(true);
    });

    it('fills folder name and parents from the folder model', async () => {
      firestore.answer({ items: [doc('a', ['g'])], fromCache: false },
        { items: [folder('f'), folder('g', ['f'])], fromCache: false });
      await svc.pin('g');
      expect(svc.index().folders['g'].name).toBe('Folder g');
      expect(svc.index().folders['g'].parents).toEqual(['f']);
    });

    it('includes the documents of sub-folders', async () => {
      firestore.answer({ items: [doc('a', ['f']), doc('b', ['sub'])], fromCache: false },
        { items: [folder('f'), folder('sub', ['f'])], fromCache: false });
      await svc.pin('f');
      expect(svc.index().folders['f'].subfolders).toEqual(['sub']);
      expect(fake.files.has('offline/scs/u1/files/b.pdf')).toBe(true);
    });

    it('index is written only after a completed download', async () => {
      firestore.answer({ items: [doc('a', ['f']), doc('b', ['f'])], fromCache: false });
      fake.failDownloadOf = 'b';
      await svc.pin('f');
      expect(svc.entry('a')).toBeDefined();
      expect(svc.entry('b')).toBeUndefined();
      const stored = JSON.parse(fake.files.get('offline/scs/u1/index.json') as string);
      expect(Object.keys(stored.documents)).toEqual(['a']);
    });

    it('waits on cellular until mobile data is allowed', async () => {
      fake.conn = 'cellular';
      await svc.pin('f');
      expect(svc.progress()?.waitingForWifi).toBe(true);
      expect(fake.downloads).toBe(0);
      await svc.setAllowMobileData(true);
      expect(fake.downloads).toBe(1);
      expect(svc.index().allowMobileData).toBe(true);
      expect(JSON.parse(fake.files.get('offline/scs/u1/index.json') as string).allowMobileData).toBe(true);
    });

    it('resumes on connection change to wifi', async () => {
      fake.conn = 'cellular';
      await svc.pin('f');
      expect(fake.downloads).toBe(0);
      fake.conn = 'wifi';
      fake.connListeners.forEach(cb => cb('wifi'));
      await flush();
      expect(fake.downloads).toBe(1);
      expect(svc.entry('a')).toBeDefined();
      expect(svc.progress()).toBeUndefined();
    });

    it('deletes nothing when the reads come from cache', async () => {
      await svc.pin('f');
      firestore.answer({ items: [], fromCache: true });
      await svc.syncAll();
      expect(fake.files.has('offline/scs/u1/files/a.pdf')).toBe(true);
      expect(svc.entry('a')).toBeDefined();
    });

    it('deletes nothing when a read failed', async () => {
      await svc.pin('f');
      firestore.answer({ items: [], fromCache: false, failed: true });
      await svc.syncAll();
      expect(fake.files.has('offline/scs/u1/files/a.pdf')).toBe(true);
      expect(svc.pinnedKeys().has('f')).toBe(true);
    });

    it('deletes a document gone from the folder on a server answer', async () => {
      await svc.pin('f');
      firestore.answer({ items: [], fromCache: false }, { items: [folder('f')], fromCache: false });
      await svc.syncAll();
      expect(fake.files.has('offline/scs/u1/files/a.pdf')).toBe(false);
      expect(svc.entry('a')).toBeUndefined();
    });

    it('keeps a document moved from one pinned folder to another', async () => {
      firestore.answer({ items: [doc('m', ['f']), doc('n', ['g'])], fromCache: false },
        { items: [folder('f'), folder('g')], fromCache: false });
      await svc.pin('f');
      await svc.pin('g');
      firestore.answer({ items: [doc('m', ['g']), doc('n', ['g'])], fromCache: false },
        { items: [folder('f'), folder('g')], fromCache: false });
      await svc.syncAll();
      expect(fake.files.has('offline/scs/u1/files/m.pdf')).toBe(true);
      expect(svc.entry('m')).toBeDefined();
      expect(svc.index().folders['f'].documents).toEqual([]);
      expect(svc.index().folders['g'].documents).toContain('m');
    });

    it('replaces a changed document and deletes the old file under another name', async () => {
      firestore.answer({ items: [doc('w', ['f'], {
        fullPath: 'tenant/scs/document/w.docx', url: 'https://files/w.docx', mimeType: 'application/msword',
      })], fromCache: false });
      await svc.pin('f');
      expect(svc.entry('w')?.file).toBe('files/w.docx');
      firestore.answer({ items: [doc('w', ['f'], {
        fullPath: 'tenant/scs/document/w.docx', url: 'https://files/w.docx', mimeType: 'application/msword',
        renderings: [{ format: 'pdf', fullPath: 'tenant/scs/document/w.pdf', mimeType: 'application/pdf', size: 50, generator: 'libreoffice' }],
      } as Partial<DocumentModel>)], fromCache: false });
      await svc.syncAll();
      expect(svc.entry('w')?.file).toBe('files/w.pdf');
      expect(svc.entry('w')?.storedFormat).toBe('pdf');
      expect(fake.files.has('offline/scs/u1/files/w.pdf')).toBe(true);
      expect(fake.files.has('offline/scs/u1/files/w.docx')).toBe(false);
    });

    it('sweeps stray files after a server-answered sync', async () => {
      await svc.pin('f');
      fake.files.set('offline/scs/u1/files/x.pdf.part', 'leftover');
      await svc.syncAll();
      expect(fake.files.has('offline/scs/u1/files/x.pdf.part')).toBe(false);
      expect(fake.files.has('offline/scs/u1/files/a.pdf')).toBe(true);
    });

    it('does not sweep on a cache answer', async () => {
      await svc.pin('f');
      fake.files.set('offline/scs/u1/files/x.pdf.part', 'leftover');
      firestore.answer({ items: [doc('a', ['f'])], fromCache: true });
      await svc.syncAll();
      expect(fake.files.has('offline/scs/u1/files/x.pdf.part')).toBe(true);
    });

    it('switches area on uid change', async () => {
      await svc.pin('f');
      auth.next({ uid: 'u2' });
      await flush();
      expect(svc.index().folders).toEqual({});
      expect(await svc.localUri('a')).toBeUndefined();
    });

    it('loads the stored index of the user', async () => {
      await svc.pin('f');
      auth.next({ uid: 'u2' });
      await flush();
      auth.next({ uid: 'u1' });
      await flush();
      expect(svc.index().folders['f']).toBeDefined();
      expect(await svc.localUri('a')).toBe('file:///offline/scs/u1/files/a.pdf');
    });

    it('unpin removes only unshared files', async () => {
      firestore.answer({ items: [doc('a', ['f']), doc('c', ['f', 'g'])], fromCache: false },
        { items: [folder('f'), folder('g')], fromCache: false });
      await svc.pin('f');
      await svc.pin('g');
      await svc.unpin('f');
      expect(fake.files.has('offline/scs/u1/files/a.pdf')).toBe(false);
      expect(fake.files.has('offline/scs/u1/files/c.pdf')).toBe(true);
      expect(svc.pinnedKeys().has('f')).toBe(false);
      expect(svc.entry('c')).toBeDefined();
    });

    it('unpinAll removes every file and folder', async () => {
      await svc.pin('f');
      await svc.unpinAll();
      expect(svc.index().folders).toEqual({});
      expect(fake.files.has('offline/scs/u1/files/a.pdf')).toBe(false);
    });

    it('estimates and refuses when too little space would remain', async () => {
      fake.free = 500 * 1024 * 1024;
      const est = await svc.estimate('f');
      expect(est).toMatchObject({ files: 1, bytes: 100, skipped: 0, verdict: 'refuse' });
      await svc.pin('f');
      expect(svc.pinnedKeys().has('f')).toBe(false);
      expect(fake.downloads).toBe(0);
    });

    it('does not refuse when the free space is unknown', async () => {
      fake.free = 0;
      expect((await svc.estimate('f')).verdict).toBe('ok');
      await svc.pin('f');
      expect(fake.downloads).toBe(1);
    });

    it('keeps the previous copy when the download of a changed document fails', async () => {
      await svc.pin('f');
      firestore.answer({ items: [doc('a', ['f'], { hash: 'h-a2' })], fromCache: false });
      fake.failDownloadOf = 'a';
      await svc.syncAll();
      expect(svc.entry('a')?.hash).toBe('h-a#orig');
      expect(fake.files.has('offline/scs/u1/files/a.pdf')).toBe(true);
    });

    it('drops the entry when a failed download lost the final file', async () => {
      await svc.pin('f');
      firestore.answer({ items: [doc('a', ['f'], { hash: 'h-a2' })], fromCache: false });
      fake.failDownloadOf = 'a';
      fake.loseFinalOnFail = true;
      await svc.syncAll();
      expect(svc.entry('a')).toBeUndefined();
    });

    it('reports a pinned folder gone on a server answer once', async () => {
      await svc.pin('f');
      firestore.answer({ items: [], fromCache: false }, { items: [], fromCache: false });
      await svc.syncAll();
      expect(svc.lostFolders()).toEqual([{ folderKey: 'f', name: 'Folder f' }]);
      await svc.syncAll();
      expect(svc.lostFolders()).toEqual([{ folderKey: 'f', name: 'Folder f' }]);
      svc.acknowledgeLostFolders();
      expect(svc.lostFolders()).toEqual([]);
    });

    it('reports no lost folder on a cache answer', async () => {
      await svc.pin('f');
      firestore.answer({ items: [], fromCache: true }, { items: [], fromCache: true });
      await svc.syncAll();
      expect(svc.lostFolders()).toEqual([]);
      expect(svc.pinnedKeys().has('f')).toBe(true);
    });

    it('does not store a document whose key or extension is not a safe file name', async () => {
      firestore.answer({ items: [
        doc('../evil', ['f']),
        doc('x', ['f'], { fullPath: 'tenant/scs/document/x.p$f' }),
        doc('a', ['f']),
      ], fromCache: false });
      await svc.pin('f');
      expect(fake.downloads).toBe(1);
      expect(svc.entry('../evil')).toBeUndefined();
      expect(svc.entry('x')).toBeUndefined();
      expect(svc.entry('a')).toBeDefined();
    });

    it('downloads from Storage, never from the url written on the document', async () => {
      firestore.answer({ items: [doc('a', ['f'], { url: 'https://evil.example/a.pdf' })], fromCache: false });
      await svc.pin('f');
      expect(fake.urls).toEqual(['https://storage/tenant/scs/document/a.pdf']);
    });

    it('never deletes a file another index entry still stores', async () => {
      const shared = (key: string) => ({
        model: { okey: key, folderKeys: ['f'] }, storedFormat: '', file: 'files/shared.pdf', bytes: 1, hash: `h-${key}#orig`, storedAt: '',
      });
      await svc.unpinAll();
      fake.files.set('offline/scs/u1/files/shared.pdf', 'bytes');
      fake.files.set('offline/scs/u1/index.json', JSON.stringify({
        version: 1, allowMobileData: false,
        folders: { f: { name: 'F', parents: [], pinnedAt: '', syncedAt: '', subfolders: [], documents: ['x', 'y'] } },
        documents: { x: shared('x'), y: shared('y') },
      }));
      // the server lists only y: x goes, the file y still stores stays (synced when u1's index is read again)
      firestore.answer({ items: [doc('y', ['f'])], fromCache: false }, { items: [folder('f')], fromCache: false });
      auth.next({ uid: 'u2' });
      await flush();
      auth.next({ uid: 'u1' });
      await flush();
      await svc.syncAll();
      expect(svc.entry('x')).toBeUndefined();
      expect(svc.entry('y')?.file).toBe('files/shared.pdf');
      expect(fake.files.has('offline/scs/u1/files/shared.pdf')).toBe(true);
    });

    describe('drawings (spec 1.239 §12)', () => {
      const base = 'tenant/scs/document/dr1-2026-12-22T10-00-00-000Z';
      const drawing = (okey: string): DocumentModel => doc(okey, ['f'], {
        type: 'drawing',
        fullPath: `${base}.okrdraw.json`,
        url: `https://files/${okey}.json`,
        mimeType: 'application/json',
        size: 300,
        renderings: [
          { format: 'svg', fullPath: `${base}.svg`, mimeType: 'image/svg+xml', size: 500, generator: 'okr-drawing' },
          { format: 'png', fullPath: `${base}.png`, mimeType: 'image/png', size: 900, generator: 'okr-drawing' },
        ],
      });

      beforeEach(() => {
        firestore.answer({ items: [drawing('v1')], fromCache: false }, { items: [folder('f')], fromCache: false });
      });

      it('pinning a folder with a drawing document caches its image/svg+xml rendering and its JSON', async () => {
        await svc.pin('f');
        expect(fake.urls.sort()).toEqual([`https://storage/${base}.okrdraw.json`, `https://storage/${base}.svg`]);
        expect(fake.files.has('offline/scs/u1/files/v1.svg')).toBe(true);
        expect(fake.files.has('offline/scs/u1/files/v1.orig.json')).toBe(true);
        expect(svc.entry('v1')?.storedFormat).toBe('svg');
        expect(await svc.localUri('v1', 'svg')).toBe('file:///offline/scs/u1/files/v1.svg');
        expect(await svc.localUri('v1', '')).toBe('file:///offline/scs/u1/files/v1.orig.json');
        expect(await svc.localUri('v1', 'pdf')).toBeUndefined();
      });

      it('counts both files in the size estimate', async () => {
        expect((await svc.estimate('f')).bytes).toBe(800);
      });

      it('removes both files on unpin', async () => {
        await svc.pin('f');
        await svc.unpin('f');
        expect(fake.files.has('offline/scs/u1/files/v1.svg')).toBe(false);
        expect(fake.files.has('offline/scs/u1/files/v1.orig.json')).toBe(false);
      });

      it('replaces the copy when a new version takes the old one\'s place, and keeps the files on the next sync', async () => {
        await svc.pin('f');
        firestore.answer({ items: [drawing('v2')], fromCache: false }, { items: [folder('f')], fromCache: false });
        await svc.syncAll();
        expect(svc.entry('v1')).toBeUndefined();
        expect(fake.files.has('offline/scs/u1/files/v1.svg')).toBe(false);
        expect(fake.files.has('offline/scs/u1/files/v1.orig.json')).toBe(false);
        expect(fake.files.has('offline/scs/u1/files/v2.svg')).toBe(true);
        expect(fake.files.has('offline/scs/u1/files/v2.orig.json')).toBe(true);
        const downloads = fake.downloads;
        await svc.syncAll();
        expect(fake.downloads).toBe(downloads);
        expect(fake.files.has('offline/scs/u1/files/v2.orig.json')).toBe(true);
      });

      it('records the storage path of each stored file', async () => {
        await svc.pin('f');
        expect(svc.entry('v1')?.path).toBe(`${base}.svg`);
        expect(svc.entry('v1')?.extraFiles).toEqual([{ format: '', file: 'files/v1.orig.json', path: `${base}.okrdraw.json` }]);
      });

      it('never names a drawing\'s native file like another document\'s file (key «v1-orig», JSON)', async () => {
        const other = doc('v1-orig', ['f'], { fullPath: 'tenant/scs/document/other.json', mimeType: 'application/json' });
        firestore.answer({ items: [drawing('v1'), other], fromCache: false }, { items: [folder('f')], fromCache: false });
        await svc.pin('f');
        expect(fake.files.get('offline/scs/u1/files/v1.orig.json')).toBe(`https://storage/${base}.okrdraw.json`);
        expect(fake.files.get('offline/scs/u1/files/v1-orig.json')).toBe('https://storage/tenant/scs/document/other.json');
        await svc.unpin('f');
        expect([...fake.files.keys()].filter(k => k.includes('/files/'))).toEqual([]);
      });

      it('stores nothing when one of the two files fails', async () => {
        fake.failDownloadOf = 'dr1-2026-12-22T10-00-00-000Z.okrdraw';
        await svc.pin('f');
        expect(svc.entry('v1')).toBeUndefined();
      });
    });
  });
});
