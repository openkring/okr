import { Injector, runInInjectionContext, signal } from '@angular/core';
import { BehaviorSubject, firstValueFrom } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const holder = vi.hoisted(() => ({
  auth: undefined as unknown as { asObservable(): unknown },
  shown: new Map<string, string>(),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, convertFileSrc: (uri: string) => uri.replace('file://', 'capacitor://localhost/_capacitor_file_') },
}));
vi.mock('rxfire/auth', () => ({ authState: () => holder.auth.asObservable() }));
vi.mock('@okr/shared-config', async () => {
  const { InjectionToken } = await import('@angular/core');
  return {
    ENV: new InjectionToken('ENV'),
    STORAGE: new InjectionToken('STORAGE'),
    AUTH: new InjectionToken('AUTH'),
    setOfflineImages: (images: Map<string, string>) => { holder.shown = images; },
  };
});
vi.mock('@okr/shared-data-access', () => ({ FirestoreService: class FirestoreService {} }));

import { AUTH, ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { MenuItemModel } from '@okr/shared-models';
import { OfflineDocs, offlineDocs$ } from '@okr/shared-util-core';

import { OFFLINE_FILE_STORE, OfflineConnection } from './offline-file.store';
import { OfflineFolderService } from './offline-folder.service';
import { OfflinePagesService } from './offline-pages.service';

const HOUR = 60 * 60 * 1000;

class FakeStore {
  public files = new Map<string, string>();
  public urls: string[] = [];
  public failFor: string | undefined;
  public conn: OfflineConnection = 'wifi';
  public free = 50 * 1024 * 1024 * 1024;
  public resume: (() => void)[] = [];
  /** runs while a download is in flight, before its file lands */
  public whileLoading: (() => Promise<void>) | undefined;

  public async readText(area: string, file: string): Promise<string | undefined> { return this.files.get(`${area}/${file}`); }
  public async writeText(area: string, file: string, text: string): Promise<void> { this.files.set(`${area}/${file}`, text); }
  public async download(url: string, area: string, file: string): Promise<number> {
    this.urls.push(url);
    if (this.failFor && url.includes(this.failFor)) throw new Error('fetch failed');
    const hook = this.whileLoading;
    this.whileLoading = undefined;
    if (hook) await hook();
    this.files.set(`${area}/${file}`, url);
    return 100;
  }
  public async remove(area: string, file: string): Promise<void> { this.files.delete(`${area}/${file}`); }
  public async list(area: string, dir: string): Promise<string[]> {
    const prefix = `${area}/${dir}/`;
    return [...this.files.keys()].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length));
  }
  public async uri(area: string, file: string): Promise<string> { return `file:///${area}/${file}`; }
  public async freeBytes(): Promise<number> { return this.free; }
  public async connection(): Promise<OfflineConnection> { return this.conn; }
  public onConnectionChange(): () => void { return () => undefined; }
  public onResume(cb: () => void): () => void { this.resume.push(cb); return () => undefined; }
  public images(uid = 'u1'): string[] {
    return [...this.files.keys()].filter(k => k.includes(`/${uid}/pages/`));
  }
}

type Doc = Record<string, unknown>;

const DOCS_FILE = 'offline/bkg/u1/pages-docs.json';
const savedDocs = (): Promise<OfflineDocs> => firstValueFrom(offlineDocs$);

class FakeFirestore {
  public docs = new Map<string, Doc>();
  public reads: string[] = [];
  public offline = false;
  public items: MenuItemModel[] = [];
  public async getDataFromServerStrict(): Promise<MenuItemModel[]> {
    this.reads.push('menuItems');
    if (this.offline) throw new Error('offline');
    return this.items;
  }
  public async readObjectStrict(path: string): Promise<Doc | undefined> {
    this.reads.push(path);
    if (this.offline) throw new Error('offline');
    return this.docs.get(path);
  }
}

const item = (name: string, url: string, menuItems: string[] = []): MenuItemModel =>
  ({ okey: name, name, label: name, action: url ? 'navigate' : 'sub', url, menuItems, tenants: ['bkg'] }) as unknown as MenuItemModel;
const A = 'tenant/bkg/a.jpg';
const B = 'tenant/bkg/b.jpg';
const SHARED = 'tenant/bkg/shared.jpg';

async function flush(): Promise<void> {
  for (let i = 0; i < 40; i++) await new Promise(r => setTimeout(r, 0));
}

describe('OfflinePagesService', () => {
  let store: FakeStore;
  let firestore: FakeFirestore;
  let auth: BehaviorSubject<{ uid: string } | null>;
  const enabled = signal(true);
  const folderIndex = signal({ allowMobileData: false });

  function create(): OfflinePagesService {
    const injector = Injector.create({
      providers: [
        { provide: ENV, useValue: { tenantId: 'bkg', services: { imgixBaseUrl: 'https://imgix.test' } } },
        { provide: AUTH, useValue: {} },
        { provide: FirestoreService, useValue: firestore },
        { provide: OFFLINE_FILE_STORE, useValue: store },
        { provide: OfflineFolderService, useValue: { enabled, index: folderIndex, start: async () => undefined } },
      ],
    });
    return runInInjectionContext(injector, () => new OfflinePagesService());
  }

  async function started(): Promise<OfflinePagesService> {
    const svc = create();
    await svc.start();
    await flush();
    return svc;
  }

  async function save(svc: OfflinePagesService, name: string): Promise<void> {
    await svc.pin(await svc.estimate(name), name);
  }

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    enabled.set(true);
    folderIndex.set({ allowMobileData: false });
    holder.shown = new Map();
    store = new FakeStore();
    firestore = new FakeFirestore();
    firestore.items = [item('trip', '', ['p1', 'p2']), item('p1', '/private/one'), item('p2', '/private/two'), item('other', '', ['p3']), item('p3', '/private/three')];
    const tenants = ['bkg'];
    firestore.docs = new Map<string, Doc>([
      ['pages/one', { okey: 'one', tenants, sections: ['s1'] }],
      ['pages/two', { okey: 'two', tenants: ['system'], sections: ['acc'], bannerUrl: SHARED }],
      ['pages/three', { okey: 'three', tenants, sections: [], bannerUrl: SHARED }],
      ['sections/s1', { okey: 's1', tenants, type: 'gallery', properties: { images: [{ url: A }] } }],
      ['sections/acc', { okey: 'acc', tenants, type: 'accordion', properties: { items: [{ key: 'inner' }] } }],
      ['sections/inner', { okey: 'inner', tenants, type: 'article', properties: { image: { url: B } } }],
    ]);
    auth = new BehaviorSubject<{ uid: string } | null>({ uid: 'u1' });
    holder.auth = auth;
  });

  it('reads nothing while no menu is saved', async () => {
    const svc = await started();
    store.resume.forEach(cb => cb());
    await svc.refresh();
    await flush();
    expect(firestore.reads).toEqual([]);
  });

  it('estimates pages and images, including sections nested in an accordion', async () => {
    const svc = await started();
    const estimate = await svc.estimate('trip');
    expect(estimate.pages).toEqual(['one', 'two']);
    expect([...estimate.images].sort()).toEqual([A, B, SHARED].sort());
    expect(estimate.verdict).toBe('ok');
    expect(store.images()).toEqual([]);
  });

  it('reads the own copy and the shared document, so the page view finds both answers in the cache', async () => {
    firestore.docs.set('sections/s1_bkg', { okey: 's1_bkg', tenants: ['bkg'], type: 'gallery', properties: { images: [{ url: 'tenant/bkg/own.jpg' }] } });
    const svc = await started();
    const { images } = await svc.estimate('trip');
    expect(firestore.reads).toEqual(expect.arrayContaining(['pages/one', 'pages/one_bkg', 'sections/s1', 'sections/s1_bkg']));
    expect(images).toContain('tenant/bkg/own.jpg');
    expect(images).not.toContain(A);
  });

  it('ignores pages of another tenant and archived ones', async () => {
    firestore.docs.set('pages/one', { okey: 'one', tenants: ['scs'], sections: ['s1'] });
    firestore.docs.set('pages/two', { okey: 'two', tenants: ['bkg'], isArchived: true, sections: [] });
    expect((await (await started()).estimate('trip')).pages).toEqual([]);
  });

  it('saves the images, shows them from the device, and finds them after a restart', async () => {
    const svc = await started();
    await save(svc, 'trip');
    expect(store.images()).toHaveLength(3);
    expect(holder.shown.get(A)).toMatch(/^capacitor:\/\/localhost\/_capacitor_file_\/offline\/bkg\/u1\/pages\/.+\.webp$/);
    expect(svc.progress()).toBeUndefined();

    holder.shown = new Map();
    firestore.offline = true;
    store.conn = 'none';
    const again = await started();
    expect(Object.keys(again.index().menus)).toEqual(['trip']);
    expect([...holder.shown.keys()].sort()).toEqual([A, B, SHARED].sort());
  });

  it('saves the texts, and finds them after a restart without a connection', async () => {
    firestore.docs.set('sections/s1_bkg', { okey: 's1_bkg', tenants: ['bkg'], type: 'article' });
    await save(await started(), 'trip');
    const keys = ['pages/one', 'pages/two', 'sections/acc', 'sections/inner', 'sections/s1', 'sections/s1_bkg'];
    expect([...(await savedDocs()).keys()].sort()).toEqual(keys);

    firestore.offline = true;
    store.conn = 'none';
    await started();
    expect([...(await savedDocs()).keys()].sort()).toEqual(keys);
    expect((await savedDocs()).get('pages/one')).toMatchObject({ sections: ['s1'] });
  });

  it('takes over changed and deleted texts on refresh, and keeps them when the server cannot be read', async () => {
    const svc = await started();
    await save(svc, 'trip');
    firestore.docs.set('pages/one', { okey: 'one', tenants: ['bkg'], sections: [], title: 'neu' });
    firestore.docs.delete('pages/two');
    firestore.offline = true;
    await svc.refresh();
    expect((await savedDocs()).has('pages/two')).toBe(true);
    firestore.offline = false;
    await svc.refresh();
    expect([...(await savedDocs()).entries()]).toEqual([['pages/one', expect.objectContaining({ title: 'neu' })]]);
    expect(store.files.get(DOCS_FILE)).toContain('neu');
  });

  it('reads the texts of a menu that was saved before they had a file', async () => {
    await save(await started(), 'trip');
    store.files.delete(DOCS_FILE);
    await started();
    expect((await savedDocs()).has('pages/one')).toBe(true);
    expect(store.files.has(DOCS_FILE)).toBe(true);
  });

  it('forgets the texts of a removed menu, and hides them after logout', async () => {
    const svc = await started();
    await save(svc, 'trip');
    await save(svc, 'other');
    await svc.unpin('trip');
    expect([...(await savedDocs()).keys()]).toEqual(['pages/three']);
    expect(store.files.get(DOCS_FILE)).not.toContain('pages/one');
    auth.next(null);
    await flush();
    expect((await savedDocs()).size).toBe(0);
  });

  it('refuses when the device has too little space', async () => {
    const svc = await started();
    store.free = 1024;
    await save(svc, 'trip');
    expect(svc.index().menus).toEqual({});
    expect(store.urls).toEqual([]);
  });

  it('waits for Wi-Fi unless mobile data is allowed', async () => {
    store.conn = 'cellular';
    const svc = await started();
    await save(svc, 'trip');
    expect(svc.progress()?.waitingForWifi).toBe(true);
    expect(store.urls).toEqual([]);
    folderIndex.set({ allowMobileData: true });
    await svc.resume();
    expect(store.images()).toHaveLength(3);
  });

  it('keeps a failed image pending and loads it with the next sync', async () => {
    const svc = await started();
    store.failFor = 'a.jpg';
    await save(svc, 'trip');
    expect(store.images()).toHaveLength(2);
    expect(holder.shown.has(A)).toBe(false);
    store.failFor = undefined;
    await svc.resume();
    expect(holder.shown.has(A)).toBe(true);
  });

  it('changes and deletes nothing when the server cannot be read', async () => {
    const svc = await started();
    await save(svc, 'trip');
    const before = svc.index();
    firestore.offline = true;
    expect(await svc.refresh()).toBe(false);
    expect(svc.index()).toEqual(before);
    expect(store.images()).toHaveLength(3);
  });

  it('loads new images and drops unused ones on refresh', async () => {
    const svc = await started();
    await save(svc, 'trip');
    firestore.docs.set('sections/s1', { okey: 's1', tenants: ['bkg'], type: 'gallery', properties: { images: [{ url: 'tenant/bkg/new.jpg' }] } });
    expect(await svc.refresh()).toBe(true);
    expect(holder.shown.has(A)).toBe(false);
    expect(holder.shown.has('tenant/bkg/new.jpg')).toBe(true);
    expect(store.images()).toHaveLength(3);
  });

  it('keeps the copy of a menu whose pages are all gone', async () => {
    const svc = await started();
    await save(svc, 'trip');
    firestore.items = [];
    await svc.refresh();
    expect(svc.index().menus['trip'].pages).toEqual(['one', 'two']);
    expect(store.images()).toHaveLength(3);
  });

  it('reads the pages again on resume only after six hours', async () => {
    const svc = await started();
    await save(svc, 'trip');
    firestore.reads = [];
    store.resume.forEach(cb => cb());
    await flush();
    expect(firestore.reads).toEqual([]);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 7 * HOUR);
    store.resume.forEach(cb => cb());
    await flush();
    clock.mockRestore();
    expect(firestore.reads).toContain('menuItems');
  });

  it('keeps an image another saved menu still uses', async () => {
    const svc = await started();
    await save(svc, 'trip');
    await save(svc, 'other');
    await svc.unpin('trip');
    expect([...holder.shown.keys()]).toEqual([SHARED]);
    expect(store.images()).toHaveLength(1);
    await svc.unpinAll();
    expect(store.images()).toEqual([]);
  });

  it('forgets an image whose file is gone and loads it again', async () => {
    await save(await started(), 'trip');
    const lost = store.images()[0];
    store.files.delete(lost);
    store.conn = 'none';
    await started();
    expect(holder.shown.size).toBe(2);
    store.conn = 'wifi';
    await started();
    expect(holder.shown.size).toBe(3);
  });

  it('deletes a file that lands after the menu was removed', async () => {
    const svc = await started();
    store.whileLoading = () => svc.unpin('trip');
    await save(svc, 'trip');
    expect(store.images()).toEqual([]);
    expect(holder.shown.size).toBe(0);
  });

  it('hides the images after logout and never shows them to another user', async () => {
    const svc = await started();
    await save(svc, 'trip');
    auth.next(null);
    await flush();
    expect(holder.shown.size).toBe(0);
    auth.next({ uid: 'u2' });
    await flush();
    expect(svc.index().menus).toEqual({});
    expect(store.images('u2')).toEqual([]);
  });

  it('leaves no file behind when the user logs out during a download', async () => {
    const svc = await started();
    store.whileLoading = async () => { auth.next(null); };
    await save(svc, 'trip');
    await flush();
    expect(store.images()).toEqual([]);
    expect(holder.shown.size).toBe(0);
  });

  it('does nothing outside the enabled apps', async () => {
    enabled.set(false);
    const svc = await started();
    expect(store.resume).toEqual([]);
    expect(await svc.refresh()).toBe(true);
    expect(firestore.reads).toEqual([]);
  });
});
