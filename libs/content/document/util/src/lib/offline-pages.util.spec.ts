import { describe, expect, it } from 'vitest';

import { MenuItemModel, SectionModel } from '@okr/shared-models';

import {
  OFFLINE_PAGES_REFRESH_MS, OfflinePagesIndex, emptyOfflinePagesIndex, isOfflinePagesStale, menuItemPageKey, menuPageKeys, nestedSectionKeys,
  offlineImageFile, offlineImagePaths, offlineImageSource, offlineMenuCandidates, offlineMenuSize, parseOfflinePageDocs, parseOfflinePagesIndex,
  pendingOfflineImages, pruneOfflineImages, serializeOfflinePageDocs,
} from './offline-pages.util';

const item = (name: string, extra: Partial<MenuItemModel> = {}): MenuItemModel =>
  ({ okey: name, name, action: 'sub', url: '', menuItems: [], isArchived: false, tenants: ['bkg'], ...extra }) as MenuItemModel;
const page = (name: string, extra: Partial<MenuItemModel> = {}): MenuItemModel =>
  item(name, { action: 'navigate', url: `/private/${name}/c-contentpage`, ...extra });

const TREE = [
  item('main_bkg', { menuItems: ['trip', 'empty', 'about', 'missing'] }),
  item('trip', { menuItems: ['fauna', 'intro', 'off'] }),
  item('fauna', { menuItems: ['whale', 'seal', 'trip', 'whale'] }),
  item('off', { isDisabled: true, menuItems: ['hidden'] }),
  item('empty', { menuItems: ['tracker'] }),
  page('whale'), page('seal'), page('intro'), page('hidden'), page('about'),
  item('tracker', { action: 'navigate', url: '/flights' }),
];

describe('menuItemPageKey', () => {
  it('reads the page id of private and public pages', () => {
    expect(menuItemPageKey(page('whale'), 'bkg')).toBe('whale');
    expect(menuItemPageKey(item('x', { action: 'navigate', url: '/public/home_@TID@' }), 'bkg')).toBe('home_bkg');
  });
  it('ignores other targets', () => {
    expect(menuItemPageKey(item('x', { action: 'navigate', url: '/flights' }), 'bkg')).toBeUndefined();
    expect(menuItemPageKey(item('x', { action: 'browse', url: '/private/a' }), 'bkg')).toBeUndefined();
  });
});

describe('menuPageKeys', () => {
  it('walks the tree in order, each page once, survives a cycle and skips disabled branches', () =>
    expect(menuPageKeys(TREE, 'trip', 'bkg')).toEqual(['whale', 'seal', 'intro']));
  it('prefers the own copy of a shared item', () => {
    const items = [item('m', { okey: 'm_bkg', menuItems: ['seal'] }), item('m', { menuItems: ['whale'] }), page('whale'), page('seal')];
    expect(menuPageKeys(items, 'm', 'bkg')).toEqual(['seal']);
  });
  it('is empty for an unknown menu', () => expect(menuPageKeys(TREE, 'nope', 'bkg')).toEqual([]));
});

describe('offlineMenuCandidates', () => {
  it('offers only submenus of the main menu that contain pages', () =>
    expect(offlineMenuCandidates(TREE, 'bkg').map(i => i.name)).toEqual(['trip']));
});

describe('nestedSectionKeys', () => {
  it('reads the sections of an accordion only', () => {
    const accordion = { type: 'accordion', properties: { items: [{ key: 'a_@TID@' }, { key: '' }] } } as unknown as SectionModel;
    expect(nestedSectionKeys(accordion, 'bkg')).toEqual(['a_bkg']);
    expect(nestedSectionKeys({ type: 'article', properties: {} } as unknown as SectionModel, 'bkg')).toEqual([]);
  });
});

describe('offlineImagePaths', () => {
  it('finds nested image paths once and ignores texts, links and other files', () => {
    const section = {
      properties: {
        blocks: [{ columns: [{ blocks: [{ image: { url: 'tenant/bkg/section/a/Wal ä.jpg' } }] }] }],
        images: [{ url: 'tenant/bkg/section/a/Wal ä.jpg' }, { url: 'tenant/bkg/map.PNG' }],
        text: 'see tenant/bkg/x.jpg here', link: 'https://example.org/a.jpg', doc: 'tenant/bkg/a.pdf', none: null,
      },
    };
    expect(offlineImagePaths(section)).toEqual(['tenant/bkg/section/a/Wal ä.jpg', 'tenant/bkg/map.PNG']);
  });
});

describe('offline image file and source', () => {
  it('builds a safe name that differs for similar paths', () => {
    const a = offlineImageFile('tenant/bkg/a b.jpg');
    expect(a).toMatch(/^[A-Za-z0-9._-]+\.webp$/);
    expect(a).not.toBe(offlineImageFile('tenant/bkg/a_b.jpg'));
    expect(a).not.toBe(offlineImageFile('tenant/bkg/a b.png'));
  });
  it('requests a reduced webp, and svg and gif as they are', () => {
    expect(offlineImageSource('tenant/bkg/a b.jpg', 'https://i')).toBe('https://i/tenant/bkg/a%20b.jpg?auto=compress&fit=max&w=1600&fm=webp');
    expect(offlineImageSource('tenant/bkg/a.svg', 'https://i')).toBe('https://i/tenant/bkg/a.svg');
    expect(offlineImageFile('tenant/bkg/a.GIF')).toMatch(/\.gif$/);
  });
});

describe('pages index', () => {
  const index: OfflinePagesIndex = {
    version: 1,
    menus: { trip: { label: 'Trip', pinnedAt: '', syncedAt: '2026-12-26T00:00:00.000Z', pages: ['a'], images: ['p1', 'p2'] } },
    images: { p1: { file: 'p1.webp', bytes: 10 }, old: { file: 'old.webp', bytes: 5 } },
  };
  it('lists the missing images', () => expect(pendingOfflineImages(index)).toEqual(['p2']));
  it('prunes what no menu uses', () => {
    const pruned = pruneOfflineImages(index);
    expect(pruned.remove).toEqual(['old.webp']);
    expect(Object.keys(pruned.index.images)).toEqual(['p1']);
  });
  it('sums a menu', () => {
    expect(offlineMenuSize(index, 'trip')).toEqual({ pages: 1, images: 2, stored: 1, bytes: 10 });
    expect(offlineMenuSize(index, 'nope')).toEqual({ pages: 0, images: 0, stored: 0, bytes: 0 });
  });
  it('is stale after the refresh time, and with an unreadable date', () => {
    const synced = Date.parse('2026-12-26T00:00:00.000Z');
    expect(isOfflinePagesStale(index, synced + 1000)).toBe(false);
    expect(isOfflinePagesStale(index, synced + OFFLINE_PAGES_REFRESH_MS)).toBe(true);
    expect(isOfflinePagesStale({ ...index, menus: { t: { ...index.menus['trip'], syncedAt: '' } } }, synced)).toBe(true);
    expect(isOfflinePagesStale(emptyOfflinePagesIndex(), synced)).toBe(false);
  });
  it('survives a round trip and drops unsafe entries', () => {
    expect(parseOfflinePagesIndex(JSON.stringify(index))).toEqual(index);
    const bad = { version: 1, menus: { x: { label: 'x' } }, images: { p: { file: '../index.json', bytes: 1 } } };
    expect(parseOfflinePagesIndex(JSON.stringify(bad))).toEqual(emptyOfflinePagesIndex());
    for (const text of [undefined, '', 'null', '{', '{"version":2}']) expect(parseOfflinePagesIndex(text)).toEqual(emptyOfflinePagesIndex());
  });
});

describe('pages documents', () => {
  it('survives a round trip', () => {
    const docs = { trip: { 'pages/a': { name: 'A', sections: ['s'] }, 'sections/s': { type: 'article' } } };
    expect(parseOfflinePageDocs(serializeOfflinePageDocs(docs))).toEqual(docs);
  });
  it('yields none for garbage, and drops a menu with unreadable documents', () => {
    for (const text of [undefined, '', 'null', '{', '{"version":2,"menus":{}}', '{"version":1,"menus":[]}']) expect(parseOfflinePageDocs(text)).toEqual({});
    expect(parseOfflinePageDocs('{"version":1,"menus":{"bad":{"pages/a":"x"},"ok":{"pages/b":{}}}}')).toEqual({ ok: { 'pages/b': {} } });
  });
});
