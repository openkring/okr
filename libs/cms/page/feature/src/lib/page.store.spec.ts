import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApplicationRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AlertController, ModalController, ToastController } from '@ionic/angular';
import { Router } from '@angular/router';
import { of } from 'rxjs';

import { ENV } from '@okr/shared-config';
import { AppStore } from '@okr/shared-feature';
import { mockCollection, mockError } from '@okr/shared-feature/testing';
import { I18nService } from '@okr/shared-i18n';
import { PageService } from '@okr/cms-page-data-access';
import { SectionService } from '@okr/cms-section-data-access';
import { MenuService } from '@okr/cms-menu-data-access';
import { MenuStore } from '@okr/cms-menu-feature';
import { WebsiteService } from '@okr/cms-website-data-access';
import { MenuItemModel, PageModel, WebsiteModel, WebsiteNode } from '@okr/shared-models';

import { PageStore } from './page.store';

const i18nProxy = new Proxy({}, { get: () => () => 'x' });

function appStoreMock() {
  return {
    tenantId: signal('p13'),
    currentUser: signal(undefined),
    showDebugInfo: signal(false),
    services: { imgixBaseUrl: signal('https://imgix.example') },
    getCategory: vi.fn(() => ({ name: 'c', i18nBase: '', translateItems: false, items: [] })),
    getTags: vi.fn(() => ''),
    appConfig: signal({})
  };
}

function pageServiceMock(list: unknown[] = []) {
  return {
    list: vi.fn(() => mockCollection(list)),
    read: vi.fn(() => of(undefined)),
    create: vi.fn().mockResolvedValue('new-id'),
    update: vi.fn().mockResolvedValue('updated-id'),
    delete: vi.fn().mockResolvedValue(undefined)
  };
}

const mainMenu = (): MenuItemModel => ({ ...new MenuItemModel('p13'), name: 'main_p13', action: 'main', menuItems: ['home'] });

function placementMocks(site?: WebsiteModel, confirmed = true) {
  return {
    menuService: { list: vi.fn(() => of([mainMenu()])), create: vi.fn().mockResolvedValue('menu-id') },
    menuStore: {
      confirmMove: vi.fn().mockResolvedValue(confirmed),
      appendChild: vi.fn().mockResolvedValue(true),
      isPlacementParent: vi.fn<(item: MenuItemModel) => boolean>(() => true),
    },
    websiteService: { read: vi.fn(() => of(site)), saveTree: vi.fn().mockResolvedValue('p13') },
    toastController: { create: vi.fn().mockResolvedValue({ present: vi.fn() }) },
  };
}

function makeStore(
  pageService = pageServiceMock(),
  mocks = placementMocks(),
  sectionService: object = { read: vi.fn(() => of(undefined)), searchByKeys: vi.fn(() => of([])) },
  alertController: object = {},
): PageStore {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      PageStore,
      { provide: AppStore, useValue: appStoreMock() },
      { provide: ENV, useValue: { tenantId: 'p13', useEmulators: false } },
      { provide: PageService, useValue: pageService },
      { provide: SectionService, useValue: sectionService },
      { provide: ModalController, useValue: {} },
      { provide: AlertController, useValue: alertController },
      { provide: Router, useValue: {} },
      { provide: I18nService, useValue: { translateAll: () => i18nProxy } },
      { provide: MenuService, useValue: mocks.menuService },
      { provide: MenuStore, useValue: mocks.menuStore },
      { provide: WebsiteService, useValue: mocks.websiteService },
      { provide: ToastController, useValue: mocks.toastController }
    ]
  });
  return TestBed.inject(PageStore);
}

describe('PageStore', () => {
  let store: PageStore;

  beforeEach(() => {
    store = makeStore();
  });

  it('has sensible initial filter state', () => {
    expect(store.searchTerm()).toBe('');
    expect(store.selectedTag()).toBe('');
    expect(store.selectedType()).toBe('all');
    expect(store.selectedState()).toBe('all');
    expect(store.pageId()).toBe('');
  });

  it('setters update the filter state', () => {
    store.setSearchTerm('home');
    store.setSelectedType('content');
    store.setSelectedState('published');
    store.setSelectedTag('news');
    expect(store.searchTerm()).toBe('home');
    expect(store.selectedType()).toBe('content');
    expect(store.selectedState()).toBe('published');
    expect(store.selectedTag()).toBe('news');
  });

  it('setPageId updates the pageId', () => {
    store.setPageId('p42');
    expect(store.pageId()).toBe('p42');
  });

  it('shows a page without reading the list of all pages', async () => {
    const service = pageServiceMock([]);
    store = makeStore(service);
    store.setPageId('p42');
    await TestBed.inject(ApplicationRef).whenStable();
    expect(service.read).toHaveBeenCalledWith('p42');
    expect(service.list).not.toHaveBeenCalled();
    expect(store.isLoading()).toBe(false);
  });

  it('filteredPages filters the loaded pages by search term', async () => {
    const pages = [
      { okey: '1', index: 'home', name: 'Home', type: 'content', state: 'published', tags: '', sections: [] },
      { okey: '2', index: 'about', name: 'About', type: 'content', state: 'published', tags: '', sections: [] }
    ];
    store = makeStore(pageServiceMock(pages));
    store.loadList();
    await TestBed.inject(ApplicationRef).whenStable();
    expect(store.pagesCount()).toBe(2);
    store.setSearchTerm('home');
    expect(store.filteredPages()?.map((p) => p.name)).toEqual(['Home']);
  });

  it('starts without an error and exposes error state (withErrorState)', () => {
    expect(store.isError()).toBe(false);
    expect(store.errorMessage()).toBeUndefined();
    store.setError('save failed');
    expect(store.isError()).toBe(true);
    expect(store.errorMessage()).toBe('save failed');
    store.clearError();
    expect(store.isError()).toBe(false);
  });

  it('sets error state when the pages stream fails', async () => {
    store = makeStore({ ...pageServiceMock(), list: vi.fn(() => mockError('load failed')) });
    store.loadList();
    await TestBed.inject(ApplicationRef).whenStable();
    expect(store.isError()).toBe(true);
  });
});

describe('PageStore.placeMenuEntry (spec 1.203 §5.5)', () => {
  const page = (): PageModel => ({ ...new PageModel('p13'), name: 'vorstand', title: 'Vorstand', isPrivate: true });

  it('app: confirms, then creates the deactivated entry, then writes the parent without asking again', async () => {
    const mocks = placementMocks();
    const store = makeStore(pageServiceMock(), mocks);
    await store.placeMenuEntry('pk', page(), { target: 'app', parentId: 'main_p13', label: 'Vorstand' });
    const entry = mocks.menuStore.confirmMove.mock.calls[0][0] as MenuItemModel;
    expect(entry).toMatchObject({ name: 'pk', url: '/private/pk', isDisabled: true });
    expect(mocks.menuStore.confirmMove.mock.calls[0][1].map((p: MenuItemModel) => p.name)).toEqual(['main_p13']);
    expect(mocks.menuService.create).toHaveBeenCalledWith(entry, undefined);
    expect(mocks.menuStore.appendChild).toHaveBeenCalledWith(entry, expect.objectContaining({ name: 'main_p13' }), true);
    const [confirmed] = mocks.menuStore.confirmMove.mock.invocationCallOrder;
    const [created] = mocks.menuService.create.mock.invocationCallOrder;
    const [appended] = mocks.menuStore.appendChild.mock.invocationCallOrder;
    expect(confirmed).toBeLessThan(created);
    expect(created).toBeLessThan(appended);
    expect(mocks.toastController.create).not.toHaveBeenCalled();
  });

  it('app: a cancelled confirmation creates no entry and shows a toast', async () => {
    const mocks = placementMocks(undefined, false);
    const store = makeStore(pageServiceMock(), mocks);
    await store.placeMenuEntry('pk', page(), { target: 'app', parentId: 'main_p13', label: 'Vorstand' });
    expect(mocks.menuService.create).not.toHaveBeenCalled();
    expect(mocks.menuStore.appendChild).not.toHaveBeenCalled();
    expect(mocks.toastController.create).toHaveBeenCalled();
  });

  it('app: a failed entry write leaves the parent untouched (no «Missing:» row)', async () => {
    const mocks = placementMocks();
    mocks.menuService.create.mockResolvedValue(undefined);
    const store = makeStore(pageServiceMock(), mocks);
    await store.placeMenuEntry('pk', page(), { target: 'app', parentId: 'main_p13', label: 'Vorstand' });
    expect(mocks.menuStore.appendChild).not.toHaveBeenCalled();
    expect(mocks.toastController.create).toHaveBeenCalled();
  });

  it('app: a failed parent write shows the placement toast', async () => {
    const mocks = placementMocks();
    mocks.menuStore.appendChild.mockResolvedValue(false);
    const store = makeStore(pageServiceMock(), mocks);
    await store.placeMenuEntry('pk', page(), { target: 'app', parentId: 'main_p13', label: 'Vorstand' });
    expect(mocks.toastController.create).toHaveBeenCalled();
  });

  it('loadPlacementOptions offers only the subs MenuStore lets the tenant see', async () => {
    const mocks = placementMocks();
    const main = { ...mainMenu(), menuItems: ['books', 'club'] };
    const sub = (name: string): MenuItemModel => ({ ...new MenuItemModel('p13'), name, action: 'sub', label: name, menuItems: [] });
    mocks.menuService.list.mockReturnValue(of([main, sub('books'), sub('club')]));
    mocks.menuStore.isPlacementParent.mockImplementation((i: MenuItemModel) => i.name !== 'books');
    const store = makeStore(pageServiceMock(), mocks);
    TestBed.inject(I18nService).translate = vi.fn(() => of(''));
    const { app } = await store.loadPlacementOptions();
    expect(app.map(o => o.id)).toEqual(['main_p13', 'club']);
  });

  it('website: appends a hidden page node to the chosen menu', async () => {
    const menu: WebsiteNode = { id: 'm1', type: 'menu', label: 'Verein', children: [] };
    const site = { ...new WebsiteModel('p13'), okey: 'p13', nav: [menu] };
    const mocks = placementMocks(site);
    const store = makeStore(pageServiceMock(), mocks);
    await store.placeMenuEntry('pk', page(), { target: 'website', parentId: 'm1', label: 'Vorstand' });
    const nav = mocks.websiteService.saveTree.mock.calls[0][1].nav as WebsiteNode[];
    expect(nav[0].children?.[0]).toMatchObject({ type: 'page', pageKey: 'pk', label: 'Vorstand', slug: 'vorstand', hidden: true });
  });

  it('website: a site archived since the dialog opened gets no node and shows the toast', async () => {
    const menu: WebsiteNode = { id: 'm1', type: 'menu', label: 'Verein', children: [] };
    const site = { ...new WebsiteModel('p13'), okey: 'p13', nav: [menu], isArchived: true };
    const mocks = placementMocks(site);
    const store = makeStore(pageServiceMock(), mocks);
    await store.placeMenuEntry('pk', page(), { target: 'website', parentId: 'm1', label: 'Vorstand' });
    expect(mocks.websiteService.saveTree).not.toHaveBeenCalled();
    expect(mocks.toastController.create).toHaveBeenCalled();
  });
});


describe('PageStore.linkOrCopySection (spec 1.203)', () => {
  function copyStore(created: string | undefined) {
    const pageService = pageServiceMock();
    const source = { okey: 'sec1', name: 'Vorstand', type: 'article', tenants: ['p13'] };
    const sectionService = {
      read: vi.fn(() => of(source)),
      searchByKeys: vi.fn(() => of([])),
      create: vi.fn().mockResolvedValue(created),
    };
    const alertController = {
      create: vi.fn().mockResolvedValue({ present: vi.fn(), onDidDismiss: vi.fn().mockResolvedValue({ role: 'copy' }) }),
    };
    const store = makeStore(pageService, placementMocks(), sectionService, alertController);
    const added = vi.spyOn(store, 'addSectionById').mockResolvedValue(undefined);
    return { store, sectionService, added };
  }

  it('copy: adds the new section under the key the create returned', async () => {
    const { store, sectionService, added } = copyStore('new-sec');
    await store.linkOrCopySection('sec1');
    expect(sectionService.create).toHaveBeenCalled();
    expect(added).toHaveBeenCalledWith('new-sec');
  });

  it('copy: a failed create (undefined key) adds nothing to the page', async () => {
    const { store, added } = copyStore(undefined);
    await store.linkOrCopySection('sec1');
    expect(added).not.toHaveBeenCalled();
  });
});

describe('PageStore.removeSectionById', () => {
  async function pageStore(sections: string[]) {
    const pageService = pageServiceMock();
    const page = { ...new PageModel('p13'), okey: 'p42', sections };
    pageService.read.mockReturnValue(of(page) as never);
    const store = makeStore(pageService);
    store.setPageId('p42');
    await TestBed.inject(ApplicationRef).whenStable();
    const savedSections = () => pageService.update.mock.calls.map(([saved]) => (saved as PageModel).sections);
    return { store, page, savedSections };
  }

  it('removes the section with this key', async () => {
    const { store, savedSections } = await pageStore(['a', 'b', 'c']);
    await store.removeSectionById('b');
    expect(savedSections()).toEqual([['a', 'c']]);
  });

  it('removes a section listed with the tenant placeholder, not the last one', async () => {
    const { store, savedSections } = await pageStore(['a', '@TID@_impressum', 'c']);
    await store.removeSectionById('p13_impressum');
    expect(savedSections()).toEqual([['a', 'c']]);
  });

  it('removes nothing and does not save when the page does not list the section', async () => {
    const { store, page, savedSections } = await pageStore(['a', 'b', 'c']);
    await store.removeSectionById('unknown');
    expect(savedSections()).toEqual([]);
    expect(page.sections).toEqual(['a', 'b', 'c']);
  });
});
