import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpsError } from 'firebase-functions/v2/https';
import type { PageModel, WebsiteModel } from '@okr/shared-models';
import { mapSection, type RenderInput, type SectionDoc, type TemplateSet } from '@okr/cms-website-render';

import type { Firestore } from 'firebase-admin/firestore';

import { authorizeSite, loadSiteContent, runPublish, type PublishDeps } from './publish-website';
import { TemplateMissingError } from './template-store';

const SITE = {
  okey: 'scs',
  tenants: ['scs'],
  hostingSite: 'scs-website-54aef',
  domain: 'https://seeclub.org',
  templateVersion: 'v1',
  homePageKey: 'home',
  nav: [{ id: 'n1', type: 'page', label: 'Verein', pageKey: 'verein', slug: 'verein' }],
  footer: [],
} as unknown as WebsiteModel;

const TEMPLATES = { manifest: { siteId: 'scs', version: 'v1', sectionTypes: [], fixedPages: [] }, layout: '', partials: {}, sections: {}, pages: {} } as TemplateSet;
const FILES = [
  { path: 'index.html', content: '<html></html>' },
  { path: 'verein.html', content: '<html></html>' },
  { path: 'sitemap.xml', content: '' },
];

function deps(): PublishDeps & Record<string, ReturnType<typeof vi.fn>> {
  const calls: string[] = [];
  const track = <T>(name: string, value: T) =>
    vi.fn(async () => {
      calls.push(name);
      return value;
    });
  const d = {
    calls,
    acquireLock: track('acquireLock', { id: 'lock1' }),
    closeLock: track('closeLock', undefined),
    loadContent: track('loadContent', { pages: new Map<string, PageModel>(), sections: new Map<string, SectionDoc>() }),
    loadTemplates: track('loadTemplates', TEMPLATES),
    getSanitizer: track('getSanitizer', (html: string) => html),
    renderSite: vi.fn((input: RenderInput) => {
      calls.push('renderSite');
      expect(input.imageUrl('a/b.jpg')).toContain('a/b.jpg');
      return { files: FILES, problems: [] };
    }),
    getLiveVersion: track('getLiveVersion', 'sites/scs-website-54aef/versions/live'),
    cloneStaticAssets: track('cloneStaticAssets', 'sites/scs-website-54aef/versions/new'),
    uploadFiles: track('uploadFiles', undefined),
    finalizeAndRelease: track('finalizeAndRelease', 'sites/scs-website-54aef/releases/r1'),
    markPublished: track('markPublished', undefined),
    now: vi.fn(() => 1000),
  };
  return d as unknown as PublishDeps & Record<string, ReturnType<typeof vi.fn>>;
}

const REQ = { site: SITE, dryRun: false, personKey: 'pA' };
const hostingCalls = (d: ReturnType<typeof deps>) =>
  [d['getLiveVersion'], d['cloneStaticAssets'], d['uploadFiles'], d['finalizeAndRelease']].map((f) => f.mock.calls.length);

describe('runPublish', () => {
  let d: ReturnType<typeof deps>;
  beforeEach(() => {
    d = deps();
  });

  it('refuses with alreadyRunning when the lock is held, touching nothing else', async () => {
    d['acquireLock'].mockResolvedValueOnce(undefined);
    const result = await runPublish(d, REQ);
    expect(result.problems).toEqual([{ code: 'alreadyRunning' }]);
    expect(d['loadContent']).not.toHaveBeenCalled();
    expect(d['closeLock']).not.toHaveBeenCalled();
  });

  it('returns render problems, calls no Hosting API and closes the lock refused', async () => {
    d['renderSite'].mockReturnValueOnce({ files: [], problems: [{ code: 'pageMissing', nodeId: 'n1' }] });
    const result = await runPublish(d, REQ);
    expect(result.problems).toEqual([{ code: 'pageMissing', nodeId: 'n1' }]);
    expect(result.version).toBeUndefined();
    expect(hostingCalls(d)).toEqual([0, 0, 0, 0]);
    expect(d['markPublished']).not.toHaveBeenCalled();
    expect(d['closeLock']).toHaveBeenCalledWith('scs', 'lock1', 'refused', expect.objectContaining({ problems: [{ code: 'pageMissing', nodeId: 'n1' }] }));
  });

  it('turns a missing template set into a templateMissing problem', async () => {
    d['loadTemplates'].mockRejectedValueOnce(new TemplateMissingError('websites/scs/templates/v1/website.json not found'));
    const result = await runPublish(d, REQ);
    expect(result.problems).toEqual([{ code: 'templateMissing', detail: 'websites/scs/templates/v1/website.json not found' }]);
    expect(d['renderSite']).not.toHaveBeenCalled();
    expect(hostingCalls(d)).toEqual([0, 0, 0, 0]);
    expect(d['closeLock']).toHaveBeenCalledWith('scs', 'lock1', 'refused', expect.anything());
  });

  it('runPublish refuses with templateMissing before loading content when templates are missing', async () => {
    d['loadTemplates'].mockRejectedValueOnce(new TemplateMissingError('websites/scs/templates/v1/website.json not found'));
    const result = await runPublish(d, REQ);
    expect(result.problems).toEqual([{ code: 'templateMissing', detail: 'websites/scs/templates/v1/website.json not found' }]);
    expect(d['loadContent']).not.toHaveBeenCalled();
    expect(d['closeLock']).toHaveBeenCalledWith('scs', 'lock1', 'refused', expect.anything());
  });

  it('hands the manifest to loadContent and the loaded folders to renderSite', async () => {
    const folderGalleries = { root: 'bka-album', themePath: 'thema', themePage: 'pages/thema', galleryPath: 'galerie', galleryPage: 'pages/galerie' };
    const templates = { ...TEMPLATES, manifest: { ...TEMPLATES.manifest, folderGalleries } };
    d['loadTemplates'].mockResolvedValueOnce(templates);
    const folders = { folders: [], docs: [] };
    d['loadContent'].mockResolvedValueOnce({ pages: new Map(), sections: new Map(), folders });
    await runPublish(d, { ...REQ, dryRun: true });
    expect(d['loadContent']).toHaveBeenCalledWith(SITE, templates.manifest);
    expect((d['renderSite'].mock.calls[0][0] as RenderInput).folders).toBe(folders);
  });

  it('logs a template store failure as the stage "templates"', async () => {
    d['loadTemplates'].mockRejectedValueOnce(new Error('storage down'));
    await runPublish(d, REQ).catch(() => undefined);
    expect(d['loadContent']).not.toHaveBeenCalled();
    expect(d['closeLock']).toHaveBeenCalledWith('scs', 'lock1', 'failed', { detail: 'templates', durationMs: expect.any(Number) });
  });

  it('renders on a dry run but calls no Hosting API and closes the lock dryRun', async () => {
    const result = await runPublish(d, { ...REQ, dryRun: true });
    expect(result).toMatchObject({ files: 3, pages: 2, problems: [] });
    expect(result.version).toBeUndefined();
    expect(hostingCalls(d)).toEqual([0, 0, 0, 0]);
    expect(d['markPublished']).not.toHaveBeenCalled();
    expect(d['closeLock']).toHaveBeenCalledWith('scs', 'lock1', 'dryRun', expect.objectContaining({ files: 3 }));
  });

  it('refuses noBaseRelease when the Hosting site never released', async () => {
    d['getLiveVersion'].mockResolvedValueOnce(undefined);
    const result = await runPublish(d, REQ);
    expect(result.problems).toEqual([{ code: 'noBaseRelease' }]);
    expect(d['cloneStaticAssets']).not.toHaveBeenCalled();
    expect(d['closeLock']).toHaveBeenCalledWith('scs', 'lock1', 'refused', expect.anything());
  });

  it('clones, uploads and releases in order, then writes the site fields and closes the lock done', async () => {
    d['now'].mockReturnValueOnce(1000).mockReturnValue(4500);
    const result = await runPublish(d, REQ);
    expect(result).toEqual({ version: 'sites/scs-website-54aef/versions/new', files: 3, pages: 2, durationMs: 3500, problems: [] });
    expect(d['calls']).toEqual([
      'acquireLock',
      'loadTemplates',
      'loadContent',
      'getSanitizer',
      'renderSite',
      'getLiveVersion',
      'cloneStaticAssets',
      'uploadFiles',
      'finalizeAndRelease',
      'markPublished',
      'closeLock',
    ]);
    expect(d['acquireLock']).toHaveBeenCalledWith('scs', 'pA', ['scs']);
    expect(d['loadTemplates']).toHaveBeenCalledWith('scs', 'v1');
    expect(d['cloneStaticAssets']).toHaveBeenCalledWith('scs-website-54aef', 'sites/scs-website-54aef/versions/live');
    expect(d['uploadFiles']).toHaveBeenCalledWith('sites/scs-website-54aef/versions/new', FILES);
    expect(d['finalizeAndRelease']).toHaveBeenCalledWith('scs-website-54aef', 'sites/scs-website-54aef/versions/new', expect.any(String));
    expect(d['markPublished']).toHaveBeenCalledWith('scs', {
      lastPublishedAt: new Date(1000).toISOString(),
      lastPublishedBy: 'pA',
      lastPublishedVersion: 'sites/scs-website-54aef/versions/new',
    });
    expect(d['closeLock']).toHaveBeenCalledWith('scs', 'lock1', 'done', expect.objectContaining({ version: 'sites/scs-website-54aef/versions/new', files: 3, pages: 2 }));
  });

  it('closes the lock failed with a generic stage, never the raw error text, and throws a bare internal error on a Hosting failure', async () => {
    d['uploadFiles'].mockRejectedValueOnce(new Error('Hosting POST /v1beta1/x:populateFiles failed (503)'));
    const error = await runPublish(d, REQ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpsError);
    expect((error as HttpsError).code).toBe('internal');
    expect((error as HttpsError).message).not.toContain('populateFiles');
    expect(d['finalizeAndRelease']).not.toHaveBeenCalled();
    expect(d['markPublished']).not.toHaveBeenCalled();
    expect(d['closeLock']).toHaveBeenCalledWith('scs', 'lock1', 'failed', { detail: 'hosting', durationMs: expect.any(Number) });
  });

  it('logs a load failure as the generic stage "load"', async () => {
    d['loadContent'].mockRejectedValueOnce(new Error('5 NOT_FOUND: projects/x/databases/(default)/documents/pages/secret'));
    await runPublish(d, REQ).catch(() => undefined);
    expect(d['closeLock']).toHaveBeenCalledWith('scs', 'lock1', 'failed', { detail: 'load', durationMs: expect.any(Number) });
  });

  it('keeps problem details (template or render error text) out of the log doc but returns them', async () => {
    const problems = [{ code: 'renderFailed' as const, pageKey: 'home', detail: 'Parse error on line 3: {{#each x' }];
    d['renderSite'].mockReturnValueOnce({ files: [], problems });
    const result = await runPublish(d, REQ);
    expect(result.problems).toEqual(problems);
    expect(d['closeLock']).toHaveBeenCalledWith('scs', 'lock1', 'refused', expect.objectContaining({ problems: [{ code: 'renderFailed', pageKey: 'home' }] }));
  });

  it.each(['scs-app-54aef', '', 'scs-website', 'other-project/sites/x', 'SCS-website-54aef'])(
    'refuses hostingSite %j as hostingSiteInvalid before rendering or any Hosting call',
    async (hostingSite) => {
      const result = await runPublish(d, { ...REQ, site: { ...SITE, hostingSite } as WebsiteModel });
      expect(result.problems).toEqual([{ code: 'hostingSiteInvalid' }]);
      expect(d['renderSite']).not.toHaveBeenCalled();
      expect(hostingCalls(d)).toEqual([0, 0, 0, 0]);
      expect(d['closeLock']).toHaveBeenCalledWith('scs', 'lock1', 'refused', expect.objectContaining({ problems: [{ code: 'hostingSiteInvalid' }] }));
    },
  );

  it('still throws internal when closing the lock fails after an error', async () => {
    d['loadContent'].mockRejectedValueOnce(new Error('firestore down'));
    d['closeLock'].mockRejectedValueOnce(new Error('still down'));
    const error = await runPublish(d, REQ).catch((e: unknown) => e);
    expect((error as HttpsError).code).toBe('internal');
  });
});

describe('runPublish archive banner', () => {
  const HTML = [{ path: 'index.html', content: '<html lang="de"><head></head><body></body></html>' }];
  const uploaded = (d: ReturnType<typeof deps>) => (d['uploadFiles'].mock.calls[0] as unknown as [string, { content: string }[]])[1];

  it("an archived site's uploaded html carries the banner", async () => {
    const d = deps();
    d['renderSite'].mockReturnValue({ files: HTML, problems: [] });
    await runPublish(d, { ...REQ, site: { ...SITE, isArchived: true } as WebsiteModel });
    expect(uploaded(d)[0].content).toContain('data-okr-archived');
    expect(uploaded(d)[0].content).toContain('noindex');
  });

  it("a live site's does not", async () => {
    const d = deps();
    d['renderSite'].mockReturnValue({ files: HTML, problems: [] });
    await runPublish(d, REQ);
    expect(uploaded(d)[0].content).not.toContain('data-okr-archived');
  });
});

describe('authorizeSite', () => {
  const USERS: Record<string, Record<string, unknown>> = {
    op: { tenants: ['bka'], roles: { admin: true }, personKey: 'p1' },
    kringAdmin: { tenants: ['kring'], roles: { contentAdmin: true }, personKey: 'p2' },
    scsAdmin: { tenants: ['scs'], roles: { contentAdmin: true }, personKey: 'p3' },
    loner: { roles: { contentAdmin: true } },
  };
  const SITES: Record<string, Record<string, unknown>> = {
    scs: { tenants: ['scs'] },
    old: { tenants: ['scs'], isArchived: true },
  };
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => ({ get: async () => ({ id, data: () => (name === 'users' ? USERS : SITES)[id] }) }),
    }),
  } as unknown as Firestore;
  const as = (uid: string) => ({ auth: { uid } }) as never;

  it('lets the operator act on scs', async () => {
    const { site, personKey } = await authorizeSite(db, as('op'), 'cf', 'scs', { allowOperator: true });
    expect(site.okey).toBe('scs');
    expect(personKey).toBe('p1');
  });

  it('still refuses an archived site for the operator', async () => {
    await expect(authorizeSite(db, as('op'), 'cf', 'old', { allowOperator: true })).rejects.toMatchObject({ code: 'failed-precondition' });
  });

  it('refuses the operator on another tenant\'s site without allowOperator (rollback, domains)', async () => {
    await expect(authorizeSite(db, as('op'), 'cf', 'scs')).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('allows a same-tenant contentAdmin', async () => {
    expect((await authorizeSite(db, as('scsAdmin'), 'cf', 'scs')).personKey).toBe('p3');
  });

  it('gives a user without a tenant failed-precondition', async () => {
    await expect(authorizeSite(db, as('loner'), 'cf', 'scs')).rejects.toMatchObject({ code: 'failed-precondition' });
  });

  it('gives an unknown site not-found', async () => {
    await expect(authorizeSite(db, as('scsAdmin'), 'cf', 'nope')).rejects.toMatchObject({ code: 'not-found' });
  });

  it('still refuses a kring contentAdmin on scs', async () => {
    await expect(authorizeSite(db, as('kringAdmin'), 'cf', 'scs')).rejects.toMatchObject({ code: 'permission-denied' });
  });
});

describe('loadSiteContent', () => {
  function fakeDb(data: Record<string, Record<string, unknown>>) {
    const reads: string[][] = [];
    const db = {
      collection: (c: string) => ({ doc: (id: string) => ({ path: `${c}/${id}`, id }) }),
      getAll: async (...refs: { path: string; id: string }[]) => {
        reads.push(refs.map((r) => r.path));
        return refs.map((r) => ({ id: r.id, data: () => data[r.path] }));
      },
    };
    return { db: db as unknown as Firestore, reads };
  }
  const site = {
    ...SITE,
    nav: [
      { id: 'n1', type: 'page', label: 'Verein', pageKey: 'verein', slug: 'verein' },
      { id: 'n2', type: 'page', label: 'Fremd', pageKey: 'foreign', slug: 'fremd' },
      { id: 'n3', type: 'menu', label: 'Menu', children: [{ id: 'n4', type: 'page', label: 'Alt', pageKey: 'old', slug: 'alt', isArchived: true }] },
    ],
  } as unknown as WebsiteModel;

  it('loads the tree pages of the site tenants, their sections (@TID@ resolved) and accordion items, in batches', async () => {
    const pub = { tenants: ['scs'], state: 'published', roleNeeded: 'public' };
    const { db, reads } = fakeDb({
      'pages/home': { tenants: ['scs'], sections: ['@TID@_hero'] },
      'pages/verein': { tenants: ['scs'], sections: ['acc'] },
      'pages/foreign': { tenants: ['other'], sections: ['secret'] },
      'pages/old': { tenants: ['scs'], isArchived: true, sections: [] },
      'sections/scs_hero': { ...pub, type: 'hero' },
      'sections/acc': { ...pub, type: 'accordion', properties: { items: [{ key: 'item1' }, { key: 7 }] } },
      'sections/item1': { ...pub, type: 'article' },
    });
    const { pages, sections } = await loadSiteContent(db, site);
    expect([...pages.keys()].sort()).toEqual(['home', 'old', 'verein']);
    expect(pages.get('verein')?.okey).toBe('verein');
    expect([...sections.keys()].sort()).toEqual(['acc', 'item1', 'scs_hero']);
    expect(reads).toHaveLength(3);
    expect(reads[0].sort()).toEqual(['pages/foreign', 'pages/home', 'pages/old', 'pages/verein']);
    expect(reads.flat()).not.toContain('sections/secret');
  });

  it('resolves avatar: and icon: image references to storage paths (1.200 §8.2): tenant avatar first, shared second, else the model icon', async () => {
    const pub = { tenants: ['scs'], state: 'published', roleNeeded: 'public' };
    const { db } = fakeDb({
      'pages/home': { tenants: ['scs'], sections: ['g'] },
      'sections/g': {
        ...pub,
        type: 'gallery',
        properties: { images: [{ url: 'avatar:person.a' }, { url: 'avatar:person.b' }, { url: 'avatar:org.c' }, { url: 'icon:filetypes:pdf' }, { url: 'x/y.jpg' }] },
      },
      'avatars/scs.person.a': { storagePath: 'avatars/scs.person.a/a.jpg' },
      'avatars/person.a': { storagePath: 'avatars/person.a/shared.jpg' },
      'avatars/person.b': { storagePath: 'avatars/person.b/b.jpg' },
      'persons/a': { tenants: ['scs'] },
      'persons/b': { tenants: ['scs'] },
    });
    const { sections } = await loadSiteContent(db, site);
    const urls = (sections.get('g')?.properties?.['images'] as { url: string }[]).map((i) => i.url);
    expect(urls).toEqual(['avatars/scs.person.a/a.jpg', 'avatars/person.b/b.jpg', 'logo/icons/org.svg', 'logo/filetypes/pdf.svg', 'x/y.jpg']);
    const html = mapSection('g', sections.get('g') as SectionDoc, new Map(), (h) => h, 'de');
    expect(JSON.stringify(html)).toContain('https://bkaiser.imgix.net/avatars/scs.person.a/a.jpg');
  });

  it('resolves the members of the groups its published people sections show (1.153 §13)', async () => {
    const pub = { tenants: ['scs'], state: 'published', roleNeeded: 'public' };
    const data: Record<string, Record<string, unknown>> = {
      'pages/home': { tenants: ['scs'], sections: ['board', 'draftBoard'] },
      'sections/board': { ...pub, type: 'people', properties: { type: 'group', groupId: 'vorstand' } },
      'sections/draftBoard': { tenants: ['scs'], state: 'draft', type: 'people', properties: { type: 'group', groupId: 'geheim' } },
      'persons/p1': { tenants: ['scs'], usageName: 0 },
    };
    const queries: string[] = [];
    const query = (clauses: string[]) => ({
      where: (f: string, op: string, v: unknown) => query([...clauses, `${f} ${op} ${String(v)}`]),
      orderBy: () => query(clauses),
      get: async () => {
        queries.push(clauses.join(' | '));
        const docs = clauses.includes('orgKey == vorstand')
          ? [{ orgKey: 'vorstand', orgModelType: 'group', memberKey: 'p1', memberModelType: 'person', memberName1: 'Anna', memberName2: 'Muster', tenants: ['scs'] }]
          : [];
        return { docs: docs.map((d) => ({ data: () => d })) };
      },
    });
    const db = {
      collection: (c: string) => ({ ...query([c]), doc: (id: string) => ({ path: `${c}/${id}`, id }) }),
      getAll: async (...refs: { path: string; id: string }[]) => refs.map((r) => ({ id: r.id, data: () => data[r.path] })),
    } as unknown as Firestore;
    const { people } = await loadSiteContent(db, { ...site, nav: [] } as WebsiteModel);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('orgKey == vorstand');
    expect(queries[0]).toContain('tenants array-contains-any scs');
    expect(people?.get('group.vorstand')).toEqual([{ key: 'p1', firstName: 'Anna', lastName: 'Muster', label: '', showImage: true }]);
    expect(people?.has('group.geheim')).toBe(false);
  });

  it('resolves the holders of the roles its published people sections show (1.153 §13.1)', async () => {
    const pub = { tenants: ['scs'], state: 'published', roleNeeded: 'public' };
    const anna = { key: 'p1', name1: 'Anna', name2: 'Muster', modelType: 'person' };
    const { db, reads } = fakeDb({
      'pages/home': { tenants: ['scs'], sections: ['contact', 'legacy'] },
      'sections/contact': { ...pub, type: 'people', properties: { type: 'responsibility', responsibilityIds: ['praesident', 'kassier'] } },
      'sections/legacy': { ...pub, type: 'people', properties: { type: 'responsibility', responsibilityId: 'kassier' } },
      'responsibilities/praesident': { name: 'Präsident', tenants: ['scs'], responsibleAvatar: anna },
      'responsibilities/kassier': { name: 'Kassier', tenants: ['scs'], isArchived: true, responsibleAvatar: anna },
      'persons/p1': { tenants: ['scs'], usageName: 0 },
    });
    const { people } = await loadSiteContent(db, { ...site, nav: [] } as WebsiteModel);
    expect(reads.flat()).toEqual(expect.arrayContaining(['responsibilities/praesident', 'responsibilities/kassier', 'persons/p1']));
    expect(people?.get('responsibility.praesident,kassier')).toEqual([{ key: 'p1', firstName: 'Anna', lastName: 'Muster', label: 'Präsident', showImage: true }]);
    expect(people?.get('responsibility.kassier')).toEqual([]);
  });
});

describe('loadSiteContent folder galleries (bka-website-cms §5.1)', () => {
  const pub = { tenants: ['bka'], state: 'published', roleNeeded: 'public' };
  const site = { ...SITE, okey: 'bka', tenants: ['bka'], nav: [], homePageKey: 'home' } as unknown as WebsiteModel;
  const folderGalleries = { root: 'bka-album', themePath: 'thema', themePage: 'pages/thema', galleryPath: 'galerie', galleryPage: 'pages/galerie' };
  function db() {
    const queried: string[] = [];
    const data: Record<string, Record<string, unknown>> = { 'pages/home': { tenants: ['bka'], sections: ['a'] }, 'sections/a': { ...pub, type: 'article' } };
    const firestore = {
      collection: (c: string) => ({
        doc: (id: string) => ({ path: `${c}/${id}`, id }),
        where: (f: string, op: string, v: unknown) => ({
          select: () => ({
            get: async () => {
              queried.push(`${c} ${f} ${op} ${String(v)}`);
              return { docs: c === 'folders' ? [{ id: 'usa', data: () => ({ name: 'usa', parents: ['bka-album'] }) }] : [] };
            },
          }),
        }),
      }),
      getAll: async (...refs: { path: string; id: string }[]) => refs.map((r) => ({ id: r.id, data: () => data[r.path] })),
    } as unknown as Firestore;
    return { firestore, queried };
  }

  it('reads nothing when the manifest has no folderGalleries', async () => {
    const { firestore, queried } = db();
    const content = await loadSiteContent(firestore, site, { siteId: 'bka', version: 'v1', sectionTypes: [], fixedPages: [] });
    expect(queried).toEqual([]);
    expect(content.folders).toBeUndefined();
    expect('folders' in content).toBe(false);
    const legacy = await loadSiteContent(firestore, site);
    expect(queried).toEqual([]);
    expect('folders' in legacy).toBe(false);
  });

  it('loads the tenant folders and docs when the manifest has folderGalleries', async () => {
    const { firestore, queried } = db();
    const { folders } = await loadSiteContent(firestore, site, { siteId: 'bka', version: 'v1', sectionTypes: [], fixedPages: [], folderGalleries });
    expect(queried).toEqual(['folders tenants array-contains-any bka', 'docs tenants array-contains-any bka']);
    expect(folders?.folders.map((f) => f.okey)).toEqual(['usa']);
    expect(folders?.docs).toEqual([]);
  });
});

describe('loadSiteContent contacts (1.214 §5.7)', () => {
  it('loads the org and person of a published contact section, never a person address', async () => {
    const pub = { tenants: ['scs'], state: 'published', roleNeeded: 'public' };
    const data: Record<string, Record<string, unknown>> = {
      'pages/home': { tenants: ['scs'], sections: ['kontakt'] },
      'sections/kontakt': { ...pub, type: 'contact', properties: { orgKey: 'o1', personKey: 'p1' } },
      'orgs/o1': { name: 'Verein', tenants: ['scs'] },
      'persons/p1': { firstName: 'Anna', lastName: 'Muster', tenants: ['scs'], usageName: 0 },
    };
    const queries: string[] = [];
    const db = {
      collection: (c: string) => ({
        doc: (id: string) => ({ path: `${c}/${id}`, id }),
        where: (f: string, op: string, v: unknown) => ({ get: async () => { queries.push(`${c} ${f} ${op} ${String(v)}`); return { docs: [] }; } }),
      }),
      getAll: async (...refs: { path: string; id: string }[]) => refs.map((r) => ({ id: r.id, data: () => data[r.path] })),
    } as unknown as Firestore;
    const { contacts } = await loadSiteContent(db, { ...SITE, nav: [], tenants: ['scs'], homePageKey: 'home' } as WebsiteModel);
    expect(contacts?.get('o1|p1')).toMatchObject({ orgName: 'Verein', personName: 'Anna Muster' });
    expect(queries).toEqual(['addresses parentKey == org.o1']);
  });
});

describe('runPublish people', () => {
  it('hands the loaded people to renderSite', async () => {
    const d = deps();
    const people = new Map([['group.vorstand', [{ key: 'p1', firstName: 'Anna', lastName: 'Muster', label: '', showImage: true }]]]);
    d['loadContent'].mockResolvedValueOnce({ pages: new Map(), sections: new Map(), people });
    await runPublish(d, { ...REQ, dryRun: true });
    expect((d['renderSite'].mock.calls[0][0] as RenderInput).people).toBe(people);
  });
});

describe('loadSiteContent locations (1.216 §4.3)', () => {
  it('loads the Locations of a published zoom hero and a map in an accordion, only name and position', async () => {
    const pub = { tenants: ['scs'], state: 'published', roleNeeded: 'public' };
    const data: Record<string, Record<string, unknown>> = {
      'pages/home': { tenants: ['scs'], sections: ['hero', 'acc'] },
      'sections/hero': { ...pub, type: 'hero', properties: { variant: 'zoom', zoom: { locationKey: 'l1' } } },
      'sections/acc': { ...pub, type: 'accordion', properties: { items: [{ key: 'ort' }] } },
      'sections/ort': { ...pub, type: 'map', properties: { centerLocationKey: 'l2' } },
      'locations/l1': { name: 'Haus', latitude: 46.6, longitude: 8.7, tenants: ['scs'], address: 'geheim' },
      'locations/l2': { name: 'Archiv', latitude: 1, longitude: 2, tenants: ['scs'], isArchived: true },
    };
    const db = {
      collection: (c: string) => ({ doc: (id: string) => ({ path: `${c}/${id}`, id }), where: () => ({ get: async () => ({ docs: [] }) }) }),
      getAll: async (...refs: { path: string; id: string }[]) => refs.map((r) => ({ id: r.id, data: () => data[r.path] })),
    } as unknown as Firestore;
    const { locations } = await loadSiteContent(db, { ...SITE, nav: [], tenants: ['scs'], homePageKey: 'home' } as WebsiteModel);
    expect(locations?.get('l1')).toEqual({ name: 'Haus', latitude: 46.6, longitude: 8.7 });
    expect(locations?.has('l2')).toBe(false);
  });
});
