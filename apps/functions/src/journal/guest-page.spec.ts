import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Firestore } from 'firebase-admin/firestore';

const h = vi.hoisted(() => {
  type Doc = Record<string, unknown>;
  const store = new Map<string, Doc>();
  const reads: string[] = [];
  const logs: unknown[][] = [];
  /** one entry per getAll */
  const batches: string[][] = [];
  const state: { failPages?: Error; failLinks?: Error; author: boolean; footerKeys: unknown[]; cleaned: number } = { author: true, footerKeys: [], cleaned: 0 };
  const snap = (path: string) => {
    if (!/^[^/]+(\/[^/]+)*$/.test(path) || path.split('/').length % 2 !== 0) throw new Error(`invalid path ${path}`);
    reads.push(path);
    return { id: path.split('/').pop() as string, exists: store.has(path), data: () => store.get(path) };
  };
  const ref = (path: string) => ({ path, get: async () => snap(path) });
  const collection = (path: string, filters: [string, unknown][] = []): unknown => ({
    doc: (id: string) => ref(`${path}/${id}`),
    where: (field: string, _op: string, value: unknown) => collection(path, [...filters, [field, value]]),
    get: async () => ({
      docs: [...store.keys()].filter((p) => p.startsWith(`${path}/`) && !p.slice(path.length + 1).includes('/'))
        .filter((p) => filters.every(([field, value]) => store.get(p)?.[field] === value)).map((p) => snap(p)),
    }),
  });
  const db = {
    collection: (path: string) => collection(path),
    doc: ref,
    getAll: async (...refs: { path: string }[]) => {
      if (refs.length === 0) throw new Error('getAll without a document');
      if (state.failPages && refs[0].path.startsWith('pages/')) throw state.failPages;
      batches.push(refs.map((r) => r.path));
      return refs.map((r) => snap(r.path));
    },
  };
  const log = (...args: unknown[]) => { logs.push(args); };
  return { store, reads, batches, logs, state, db, logger: { debug: log, info: log, log, warn: log, error: log } };
});

vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => h.db,
}));
vi.mock('firebase-functions/v2', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-functions/v2')>()),
  logger: h.logger,
}));
vi.mock('../security/denials', () => ({ recordDenial: async () => undefined }));
vi.mock('./journal-auth', async () => {
  const { HttpsError } = await import('firebase-functions/v2/https');
  return {
    requireJournalAuthor: async () => {
      if (!h.state.author) throw new HttpsError('permission-denied', 'Not an author of this journal.');
      return { uid: 'u1', personKey: 'bruno', tenantId: 't1', journalKey: 'j1' };
    },
  };
});
vi.mock('../calendar/deliver', () => ({
  tenantLinks: async (tenantId: string) => {
    if (h.state.failLinks) throw h.state.failLinks;
    return { appUrl: `https://${tenantId}.example` };
  },
}));
vi.mock('sanitize-html', async (importOriginal) => {
  const { default: sanitize } = await importOriginal<{ default: (...args: unknown[]) => string }>();
  return { default: (...args: unknown[]) => { h.state.cleaned++; return sanitize(...args); } };
});
// renderFooter has its own tests; here: which key reaches it, and what an unusable footer does to the view
vi.mock('../email/render-footer', () => ({
  renderFooter: async (tenantId: string, key: string | undefined) => {
    h.state.footerKeys.push([tenantId, key]);
    return key === 'good' ? { html: '<section>Fuss</section>', text: 'Fuss' } : undefined;
  },
}));

import { journalGuest, manageJournalGuest } from './guest';
import { readGuestPage, readGuestPageTitles } from './guest-page';

const CODE = '0123456789abcdef0123456789abcdef';
const db = h.db as unknown as Firestore;
const LINKS = 'journals/j1/private/guestLinks';
const putPage = (key: string, extra: Record<string, unknown> = {}) =>
  h.store.set(`pages/${key}`, { state: 'published', tenants: ['t1'], type: 'content', title: `Titel ${key}`, subTitle: 'Unter', name: `name-${key}`, sections: [`${key}-s`], isPrivate: true, notes: 'intern', ...extra });
const putSection = (key: string, extra: Record<string, unknown> = {}) =>
  h.store.set(`sections/${key}`, { state: 'published', tenants: ['t1'], type: 'article', title: 'Eis', content: { htmlContent: '<p>Text</p>' }, properties: {}, ...extra });
const journal = (extra: Record<string, unknown>) => h.store.set('journals/j1', { ...h.store.get('journals/j1'), ...extra });
const guest = (data: Record<string, unknown>) => journalGuest.run({ app: {}, rawRequest: { headers: {} }, data: { journalKey: 'j1', code: CODE, ...data } } as never) as Promise<Record<string, unknown>>;
const checkPages = (urls: unknown) => manageJournalGuest.run({ app: {}, auth: { uid: 'u1' }, data: { journalKey: 'j1', action: 'checkPages', urls } } as never);
const pageReads = () => h.reads.filter((p) => /^(pages|sections)\//.test(p));

beforeEach(() => {
  h.store.clear();
  h.reads.length = 0;
  h.batches.length = 0;
  h.logs.length = 0;
  h.state.failPages = undefined;
  h.state.failLinks = undefined;
  h.state.cleaned = 0;
  h.state.author = true;
  h.state.footerKeys.length = 0;
  h.store.set('journals/j1', { title: 'Antarktis', authorKeys: ['bruno'], tenants: ['t1'], authors: [], guests: [{ person: { key: 'anna', name1: 'Anna', name2: 'Muster' } }] });
  h.store.set(LINKS, { links: [{ personKey: 'anna', linkCode: CODE, createdAt: '2026-12-01T00:00:00.000Z' }] });
  putPage('abc');
  putSection('abc-s');
});

describe('readGuestPage', () => {
  it('sends the page with its sections, and nothing else of it', async () => {
    expect(await readGuestPage(db, 't1', 'abc')).toEqual({
      key: 'abc', title: 'Titel abc', subTitle: 'Unter',
      sections: [{ key: 'abc-s', type: 'article', title: 'Eis', subTitle: '', intro: '', introPosition: 'below', color: '', colSize: '', content: { htmlContent: '<p>Text</p>' }, properties: { images: [] } }],
    });
  });

  it('cleans the html', async () => {
    putSection('abc-s', {
      content: {
        htmlContent: '<script>x</script><style>y</style><iframe src="https://e.org"></iframe><p id="a" class="b" style="color:red" onclick="z()">T<a href="javascript:x">j</a>'
          + '<a href="/person/p1">p</a><a href="/private/k/m" target="_blank">k</a><a href="//e.org">e</a><img src="tenant/t2/x.jpg" onerror="z()"><img src="avatar:person.p1"><img src="tenant/t1/x.jpg" alt="A"></p>',
      },
    });
    expect((await readGuestPage(db, 't1', 'abc'))?.sections[0].content.htmlContent).toBe(
      '<p>T<a>j</a><a>p</a><a href="/private/k/m">k</a><a>e</a><img src="https://bkaiser.imgix.net/tenant/t1/x.jpg?auto=format&amp;fit=max&amp;w=1600" alt="A" /></p>');
  });

  it.each(['', 'a/b', '..', '__x__', 'gone'])('gives nothing for the key %j', async (key) => {
    expect(await readGuestPage(db, 't1', key)).toBeUndefined();
  });

  it('skips section keys that are no document', async () => {
    putPage('abc', { sections: ['a/b', 5, '..', 'abc-s', 'abc-s'] });
    expect((await readGuestPage(db, 't1', 'abc'))?.sections.map((s) => s.key)).toEqual(['abc-s']);
  });
});

describe('readGuestPageTitles', () => {
  it('gives the pages that can be shown, in order, with the name for an empty title', async () => {
    putPage('def', { title: '  ' });
    putSection('def-s');
    putPage('empty', { sections: [] });
    expect(await readGuestPageTitles(db, 't1', ['/private/def/m', '/private/gone/m', '/private/empty/m', '/private/abc/m', 'nonsense'])).toEqual([
      { key: 'def', title: 'name-def' }, { key: 'abc', title: 'Titel abc' },
    ]);
  });

  it('reads one section per page and round, only for pages without a visible one, and cleans nothing', async () => {
    const hidden = { roleNeeded: 'admin' };
    putPage('p1', { sections: ['a', 'b', 'c'] });
    putPage('p2', { sections: ['x', 'y', 'shared', 'never'] });
    putPage('p3', { sections: ['x', 'shared'] });
    putPage('p4', { sections: ['x', 5, 'a/b', 'gone'] });
    for (const key of ['a', 'b', 'c', 'shared', 'never']) putSection(key);
    for (const key of ['x', 'y']) putSection(key, hidden);
    expect((await readGuestPageTitles(db, 't1', ['p1', 'p2', 'p3', 'p4'].map((k) => `/private/${k}/m`))).map((p) => p.key)).toEqual(['p1', 'p2', 'p3']);
    // p3 finds `shared` in the second round, so p2 needs no read for it in the third
    expect(h.batches).toEqual([
      ['pages/p1', 'pages/p2', 'pages/p3', 'pages/p4'], ['sections/a', 'sections/x'], ['sections/y', 'sections/shared', 'sections/gone'],
    ]);
    expect(h.state.cleaned).toBe(0);
  });

  it('reads all the remaining sections at once after two rounds, and still finds a late one', async () => {
    const keys = Array.from({ length: 30 }, (_, i) => `h${i}`);
    for (const key of keys) putSection(key, { roleNeeded: 'admin' });
    putPage('late', { sections: [...keys, 'last'] });
    putPage('none', { sections: keys });
    putSection('last');
    expect((await readGuestPageTitles(db, 't1', ['/private/late/m', '/private/none/m'])).map((p) => p.key)).toEqual(['late']);
    expect(h.batches).toEqual([
      ['pages/late', 'pages/none'], ['sections/h0'], ['sections/h1'], [...keys.slice(2), 'last'].map((key) => `sections/${key}`),
    ]);
  });

  it('adds the picture for the card', async () => {
    putSection('abc-s', { properties: { images: [{ type: 0, url: 'tenant/t1/a.jpg' }] } });
    expect(await readGuestPageTitles(db, 't1', ['/private/abc/m'])).toEqual([{ key: 'abc', title: 'Titel abc', image: 'https://bkaiser.imgix.net/tenant/t1/a.jpg?auto=format&fit=max&w=800' }]);
  });

  it('reads nothing without a page', async () => {
    expect(await readGuestPageTitles(db, 't1', [])).toEqual([]);
    expect(h.reads).toEqual([]);
  });
});

describe('journalGuest page', () => {
  beforeEach(() => journal({ guestPageUrls: ['/private/abc/c-contentpage'] }));

  it('answers with a listed page', async () => {
    expect(await guest({ action: 'page', pageKey: 'abc' })).toMatchObject({ page: { key: 'abc', sections: [{ key: 'abc-s' }] } });
  });

  it.each<[string, () => void]>([
    ['not listed', () => journal({ guestPageUrls: ['/private/other/m'] })],
    ['removed from the list', () => journal({ guestPageUrls: [] })],
    ['listed in a broken list', () => journal({ guestPageUrls: 'abc' })],
    ['deleted', () => h.store.delete('pages/abc')],
    ['not published', () => putPage('abc', { state: 'draft' })],
    ['of another tenant', () => putPage('abc', { tenants: ['t2'] })],
    ['for higher roles only', () => putSection('abc-s', { roleNeeded: 'admin' })],
  ])('refuses a page that is %s', async (_name, change) => {
    change();
    await expect(guest({ action: 'page', pageKey: 'abc' })).rejects.toMatchObject({ code: 'permission-denied', message: 'page' });
  });

  it('turns full addresses into the app into internal paths, or into text', async () => {
    putSection('abc-s', { content: { htmlContent: '<a href="https://t1.example/person/p1">p</a><a href="https://t1.example/private/k/m">k</a><a href="http://example.org">e</a>' } });
    expect(await guest({ action: 'page', pageKey: 'abc' })).toMatchObject({
      page: { sections: [{ content: { htmlContent: '<a>p</a><a href="/private/k/m">k</a><a href="http://example.org">e</a>' } }] },
    });
  });

  it('answers although the address of the app cannot be read', async () => {
    h.state.failLinks = Object.assign(new Error('secret text'), { code: 14 });
    expect(await guest({ action: 'page', pageKey: 'abc' })).toMatchObject({ page: { key: 'abc' } });
    expect(h.logs).toEqual([[expect.any(String), { journalKey: 'j1', error: '14' }]]);
  });

  it('does not read a page that is not listed', async () => {
    putPage('other');
    putSection('other-s');
    await expect(guest({ action: 'page', pageKey: 'other' })).rejects.toMatchObject({ code: 'permission-denied', message: 'page' });
    expect(pageReads()).toEqual(['pages/abc', 'sections/abc-s']); // the listed page, for its albums
  });

  describe('behind an album', () => {
    const albumTo = (...keys: string[]) => ({ type: 'album', properties: { images: keys.map((key) => ({ type: 0, url: 'tenant/t1/a.jpg', actionUrl: `/private/${key}/m` })) } });
    beforeEach(() => {
      putPage('album');
      putSection('album-s', albumTo('abc'));
      journal({ guestPageUrls: ['/private/album/m'] });
    });

    it('opens the page that a picture leads to, and names it to the album', async () => {
      expect(await guest({ action: 'page', pageKey: 'abc' })).toMatchObject({ page: { key: 'abc', pageKeys: ['abc'] } });
      expect(await guest({ action: 'page', pageKey: 'album' })).toMatchObject({ page: { key: 'album', pageKeys: ['abc'] } });
    });

    it('opens nothing behind an album on such a page', async () => {
      putSection('abc-s', albumTo('far'));
      putPage('far');
      putSection('far-s');
      await expect(guest({ action: 'page', pageKey: 'far' })).rejects.toMatchObject({ code: 'permission-denied', message: 'page' });
    });

    it.each<[string, () => void]>([
      ['the album is for higher roles', () => putSection('album-s', { ...albumTo('abc'), roleNeeded: 'admin' })],
      ['the album page is a draft', () => putPage('album', { state: 'draft' })],
      ['the album page is no longer listed', () => journal({ guestPageUrls: ['/private/gone/m'] })],
      ['the page itself is a draft', () => putPage('abc', { state: 'draft' })],
      ['the page itself has nothing for guests', () => putSection('abc-s', { roleNeeded: 'admin' })],
      ['only a text links to it', () => putSection('album-s', { content: { htmlContent: '<a href="/private/abc/m">x</a>' } })],
    ])('refuses it when %s', async (_name, change) => {
      change();
      await expect(guest({ action: 'page', pageKey: 'abc' })).rejects.toMatchObject({ code: 'permission-denied', message: 'page' });
    });
  });

  it('refuses a revoked link before any page is read', async () => {
    h.store.set(LINKS, { links: [{ personKey: 'anna', linkCode: CODE, createdAt: '2026-12-01T00:00:00.000Z', revokedAt: '2026-12-02T00:00:00.000Z' }] });
    await expect(guest({ action: 'page', pageKey: 'abc' })).rejects.toMatchObject({ code: 'permission-denied', message: 'link-revoked' });
    expect(pageReads()).toEqual([]);
  });

  it('a failed read is not a refusal, and only its code is logged', async () => {
    h.state.failPages = Object.assign(new Error('secret text'), { code: 14 });
    await expect(guest({ action: 'page', pageKey: 'abc' })).rejects.toMatchObject({ code: 'unavailable' });
    expect(h.logs).toEqual([[expect.any(String), { journalKey: 'j1', error: '14' }]]);
  });
});

describe('journalGuest view', () => {
  it('a journal without the new fields gets none of them, and no page is read', async () => {
    const view = await guest({ action: 'view' });
    expect(Object.keys(view).sort()).toEqual(['footprints', 'journal', 'me']);
    expect(pageReads()).toEqual([]);
  });

  it('carries footer, pages and album', async () => {
    journal({ footerKey: 'good', guestPageUrls: ['/private/abc/m', '/private/gone/m'], showAlbum: true });
    expect(await guest({ action: 'view' })).toMatchObject({ footer: '<section>Fuss</section>', pages: [{ key: 'abc', title: 'Titel abc' }], album: true });
  });

  it('works without an unusable footer', async () => {
    journal({ footerKey: 'faulty' });
    expect(await guest({ action: 'view' })).not.toHaveProperty('footer');
    expect(h.state.footerKeys).toEqual([['t1', 'faulty']]);
  });

  it('has the Sentry address, so that a broken footer is reported', () => {
    const endpoint = (journalGuest as unknown as { __endpoint: { secretEnvironmentVariables: { key: string }[] } }).__endpoint;
    expect(endpoint.secretEnvironmentVariables.map((s) => s.key)).toContain('SENTRY_FUNCTIONS_DSN');
  });

  it.each([5, 'a/b', '..', '__x__', 'x'.repeat(201), {}, ''])('does not look up the footer key %j', async (footerKey) => {
    journal({ footerKey });
    expect(await guest({ action: 'view' })).not.toHaveProperty('footer');
    expect(h.state.footerKeys).toEqual([]);
    expect(h.logs).toEqual(footerKey === '' ? [] : [[expect.any(String), { journalKey: 'j1' }]]);
  });

  it.each(['true', 1, false])('sends no album for %j', async (showAlbum) => {
    journal({ showAlbum });
    expect(await guest({ action: 'view' })).not.toHaveProperty('album');
  });

  it('leaves the pages out when they cannot be read', async () => {
    journal({ guestPageUrls: ['/private/abc/m'], showAlbum: true });
    h.state.failPages = new Error('secret text');
    const view = await guest({ action: 'view' });
    expect(view).toMatchObject({ album: true });
    expect(view).not.toHaveProperty('pages');
    expect(h.logs).toEqual([[expect.any(String), { journalKey: 'j1', error: 'Error' }]]);
  });

  it('sends no pages when none can be shown', async () => {
    journal({ guestPageUrls: ['/private/gone/m'] });
    expect(await guest({ action: 'view' })).not.toHaveProperty('pages');
  });
});

describe('manageJournalGuest checkPages', () => {
  it('answers every address with its title, empty when it cannot be shown', async () => {
    expect(await checkPages(['/private/abc/m', '/private/gone/m', 'https://example.org', 7])).toEqual({
      pages: [{ url: '/private/abc/m', title: 'Titel abc' }, { url: '/private/gone/m', title: '' }, { url: 'https://example.org', title: '' }],
    });
    expect(await checkPages('x')).toEqual({ pages: [] });
  });

  it('is refused for somebody who is not an author', async () => {
    h.state.author = false;
    await expect(checkPages(['/private/abc/m'])).rejects.toMatchObject({ code: 'permission-denied' });
    expect(pageReads()).toEqual([]);
  });

  it('a failed read is unavailable, and only its code is logged', async () => {
    h.state.failPages = Object.assign(new Error('secret text'), { code: 14 });
    await expect(checkPages(['/private/abc/m'])).rejects.toMatchObject({ code: 'unavailable', message: 'page' });
    expect(h.logs).toEqual([[expect.any(String), { journalKey: 'j1', error: '14' }]]);
  });

  it('cuts after 20 addresses', async () => {
    const { pages } = await checkPages(Array.from({ length: 25 }, (_, i) => `/private/k${i}/m`)) as { pages: unknown[] };
    expect(pages).toHaveLength(20);
    expect(pageReads()).toHaveLength(20);
  });
});
