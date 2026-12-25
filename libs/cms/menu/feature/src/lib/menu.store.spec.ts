import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApplicationRef, signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MenuController, ModalController, PopoverController } from '@ionic/angular';
import { Router } from '@angular/router';
import { EMPTY, of } from 'rxjs';

import { ENV } from '@okr/shared-config';
import { MenuItemModel, NotificationSource } from '@okr/shared-models';
import { AppStore, SelectedBooks } from '@okr/shared-feature';
import { isInAppOn, NotificationPrefs } from '@okr/shared-util-core';
import { mockCollection, mockError } from '@okr/shared-feature/testing';
import { I18nService } from '@okr/shared-i18n';
import { AlertService, AppNavigationService, VersionCheckService } from '@okr/shared-util-angular';
import { AuthService } from '@okr/auth-data-access';
import { ActivityService } from '@okr/activity-data-access';
import { MatrixChatService } from '@okr/chat-data-access';
import { ChatStatusService } from '@okr/shared-data-access';
import { MenuService } from '@okr/cms-menu-data-access';
import { FeatureStore } from '@okr/tenant-feature';
import { FEATURE_BLOCKS, effectiveFeatures } from '@okr/tenant-util';

import { MenuStore } from './menu.store';

const tenantId = 'p13';
const i18nProxy = new Proxy({}, { get: () => () => 'x' });

function chatStatusMock(blocked = false) {
  return { isEffectivelyBlocked: vi.fn(() => blocked) };
}

function appStoreMock(currentUser: unknown = undefined) {
  const user = signal(currentUser);
  return {
    currentUser: user,
    isInAppOn: (source: NotificationSource) => !user() || isInAppOn(user() as NotificationPrefs, source),
    tenantId: signal(tenantId),
    appConfig: signal({ defaultAccountingTenantId: undefined }),
    loginEmail: signal(undefined),
    env: { tenantId },
    firestoreService: { searchData: vi.fn(() => of([])) },
    getTags: vi.fn(() => ''),
    getCategory: vi.fn(() => ({ name: 'c', i18nBase: '', translateItems: false, items: [] }))
  };
}

/**
 * `menuDoc` is the document `store.menu()` should resolve to. It is appended to the list because
 * the store now looks the node up in the SHARED menu list (see `MenuItemsStore`) instead of
 * subscribing to `MenuService.read(name)` per node — `read` was itself
 * `findByKey(this.list(), name, 'name')`, i.e. a second subscription to the same query. The doc
 * therefore needs a `name` matching the `setMenuName(...)` of the test.
 */
function menuServiceMock(list: unknown[] = [], menuDoc?: unknown) {
  return {
    list: vi.fn(() => mockCollection(menuDoc ? [...list, menuDoc] : list)),
    read: vi.fn(() => of(menuDoc)),
    create: vi.fn().mockResolvedValue('new-id'),
    update: vi.fn().mockResolvedValue('updated-id'),
    delete: vi.fn().mockResolvedValue(undefined)
  };
}

/**
 * `FeatureStore.effective` is a `Set<string>` of block ids offered to the tenant right now,
 * `hiddenMenuKeys` the per-row opt-out (gate 4, `app-config.hiddenMenuKeys`). Plain `signal()`s
 * stand in for the real computeds — `MenuStore` only ever calls them, never cares that they
 * aren't derived from rollouts/app-config.
 */
function featureStoreMock(effectiveIds: string[] = [], hiddenKeys: string[] = []) {
  return { effective: signal(new Set(effectiveIds)), hiddenMenuKeys: signal(new Set(hiddenKeys)) };
}

function makeStore(
  menuService = menuServiceMock(),
  featureStore = featureStoreMock(),
  alertService: { confirm: () => Promise<boolean> } = { confirm: () => Promise.resolve(true) },
  chat: { blocked?: boolean; currentUser?: unknown; matrix?: unknown } = {},
): MenuStore {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      MenuStore,
      { provide: AppStore, useValue: appStoreMock(chat.currentUser) },
      { provide: ChatStatusService, useValue: chatStatusMock(chat.blocked) },
      // the real one reads accounting-configs; the menu only needs the current books
      { provide: SelectedBooks, useValue: { current: signal(''), available: signal([]) } },
      { provide: MenuService, useValue: menuService },
      { provide: FeatureStore, useValue: featureStore },
      { provide: ENV, useValue: { tenantId } },
      { provide: ModalController, useValue: {} },
      { provide: MenuController, useValue: {} },
      { provide: PopoverController, useValue: {} },
      { provide: Router, useValue: { url: '/', events: EMPTY } },
      { provide: AppNavigationService, useValue: {} },
      { provide: AuthService, useValue: {} },
      { provide: ActivityService, useValue: {} },
      { provide: MatrixChatService, useValue: chat.matrix ?? { rooms: of([]), unmutedUnreadCount$: () => of(0) } },
      { provide: VersionCheckService, useValue: { getCurrentVersion: () => '1.0.0' } },
      { provide: I18nService, useValue: { translateAll: () => i18nProxy, translate: () => of('') } },
      // The store injects AlertService for the fork-ownership guard (`confirmFork`). The real
      // one pulls in TranslocoService, which this TestBed does not configure — stub it.
      // `confirm` defaults to true so the non-fork paths under test behave as before.
      { provide: AlertService, useValue: alertService }
    ]
  });
  return TestBed.inject(MenuStore);
}

describe('MenuStore', () => {
  let store: MenuStore;

  describe('chat unread badge (1.107)', () => {
    const user = { personKey: 'p1' };
    it('counts the unmuted unread rooms of this tenant for the dashboard item when chat is not blocked', async () => {
      const asked: string[] = [];
      const matrix = { unmutedUnreadCount$: (t: string) => { asked.push(t); return of(5); } };
      const s = makeStore(undefined, undefined, undefined, { currentUser: user, matrix });
      s.setMenuName('dashboard');
      await TestBed.inject(ApplicationRef).whenStable();
      expect(s.chatUnreadResource.value()).toBe(5);
      expect(asked).toEqual([tenantId]);
    });

    it('yields 0 while blocked, without touching the chat service', async () => {
      const matrix = { unmutedUnreadCount$: () => { throw new Error('chat service must not be touched while blocked'); } };
      const s = makeStore(undefined, undefined, undefined, { blocked: true, currentUser: user, matrix });
      s.setMenuName('dashboard');
      await TestBed.inject(ApplicationRef).whenStable();
      expect(s.chatUnreadResource.value()).toBe(0);
    });

    it('counts only what always notifies while the member has chat off, and everything again once it is on', async () => {
      // 2 of the 5 unread messages are in a support room
      const unmutedUnreadCount$ = vi.fn((_tenant: string, isChatOn: boolean) => of(isChatOn ? 5 : 2));
      const s = makeStore(undefined, undefined, undefined, { currentUser: { ...user, notifications: { chat: [] } }, matrix: { unmutedUnreadCount$ } });
      const currentUser = TestBed.inject(AppStore).currentUser as unknown as WritableSignal<unknown>;
      s.setMenuName('dashboard');
      await TestBed.inject(ApplicationRef).whenStable();
      expect(s.chatUnreadResource.value()).toBe(2);
      currentUser.set({ ...user, notifications: { chat: ['chat'] } });
      await TestBed.inject(ApplicationRef).whenStable();
      expect(s.chatUnreadResource.value()).toBe(5);
      currentUser.set({ ...user, notifications: { chat: ['email'] } });
      await TestBed.inject(ApplicationRef).whenStable();
      expect(s.chatUnreadResource.value()).toBe(2);
    });
  });

  beforeEach(() => {
    store = makeStore();
  });

  it('has sensible initial filter state', () => {
    expect(store.searchTerm()).toBe('');
    expect(store.selectedCategory()).toBe('all');
    expect(store.name()).toBe('');
  });

  it('setters update the filter state', () => {
    store.setSearchTerm('home');
    store.setSelectedCategory('navigate');
    store.setMenuName('main');
    expect(store.searchTerm()).toBe('home');
    expect(store.selectedCategory()).toBe('navigate');
    expect(store.name()).toBe('main');
  });

  it('filteredMenuItems filters the loaded items by search term', async () => {
    const items = [
      { okey: '1', index: 'home', action: 'navigate' },
      { okey: '2', index: 'about', action: 'navigate' }
    ];
    store = makeStore(menuServiceMock(items));
    await TestBed.inject(ApplicationRef).whenStable();
    expect(store.menuItemsCount()).toBe(2);
    store.setSearchTerm('home');
    expect(store.filteredMenuItems()?.map((m) => m.okey)).toEqual(['1']);
  });

  it('sets error state when the menu-items stream fails', async () => {
    store = makeStore({ ...menuServiceMock(), list: vi.fn(() => mockError('load failed')) });
    await TestBed.inject(ApplicationRef).whenStable();
    expect(store.isError()).toBe(true);
  });

  it('resolves the node from the shared list, without a per-node MenuService.read subscription', async () => {
    // Regression guard for the 2026-08-29 measurement: MenuService.read(name) is
    // findByKey(this.list(), ...), so a per-node resource over it re-subscribed the whole
    // tenant-wide menu query once per <bk-menu>. 86 subscriptions were left after the list
    // itself had been hoisted out. Resolving from the shared list removes them.
    const menuService = menuServiceMock([], { okey: 'main', name: 'main', menuItems: [] });
    store = makeStore(menuService);
    store.setMenuName('main');
    await TestBed.inject(ApplicationRef).whenStable();

    expect(store.menu()?.name).toBe('main');
    expect(menuService.read).not.toHaveBeenCalled();
  });

  // `aoc-data` is a real key from FEATURE_BLOCKS (@okr/tenant-util) — nested under the
  // `aoc` block's menu, owned by block id 'aoc'. `my-custom-link` is not declared by any
  // block, so it is a stand-in for a tenant-authored menu entry.
  describe("selectMenuItem: the 'workflow' action (spec 2026-08-29 §3, decision O3)", () => {
    const item = (action: string) =>
      ({ okey: 'm1', name: 'abo-kuendigen', action, url: '/private/abo', data: [] }) as unknown as MenuItemModel;

    beforeEach(() => {
      // PopoverController is provided as {} — dismissOverlay needs a dismiss() to call
      TestBed.inject(PopoverController).dismiss = vi.fn().mockResolvedValue(true);
    });

    it("fires a ui event for action 'workflow'", async () => {
      const spy = vi.spyOn(store, 'emitUiEvent').mockResolvedValue(undefined);
      await store.selectMenuItem({ url: '/' } as never, item('workflow'));
      expect(spy).toHaveBeenCalledOnce();
    });

    it("does NOT fire for a plain 'call' or 'toggle' item — every existing call menu is untouched", async () => {
      // This is the whole reason O3 chose a new MenuAction over a marker on 'call': opting in
      // is a property of the data model, not a convention someone has to remember.
      const spy = vi.spyOn(store, 'emitUiEvent').mockResolvedValue(undefined);
      await store.selectMenuItem({ url: '/' } as never, item('call'));
      await store.selectMenuItem({ url: '/' } as never, item('toggle'));
      expect(spy).not.toHaveBeenCalled();
    });

    it("dismisses the popover for 'workflow' exactly as 'call' does, so a popover-hosted menu still closes", async () => {
      vi.spyOn(store, 'emitUiEvent').mockResolvedValue(undefined);
      const dismiss = vi.fn().mockResolvedValue(true);
      TestBed.inject(PopoverController).dismiss = dismiss;
      await store.selectMenuItem({ url: '/' } as never, item('workflow'));
      expect(dismiss).toHaveBeenCalled();
    });
  });

  describe('feature-block visibility filter (D-BB-8)', () => {
    it('renders a child menu item whose owning block is effective', async () => {
      store = makeStore(
        menuServiceMock([], { okey: 'aoc-menu', name: 'aoc-menu', menuItems: ['aoc-data', 'my-custom-link'] }),
        featureStoreMock(['aoc'])
      );
      store.setMenuName('aoc-menu');
      await TestBed.inject(ApplicationRef).whenStable();
      expect(store.menu()?.menuItems).toEqual(['aoc-data', 'my-custom-link']);
    });

    it('drops a child menu item whose owning block is not effective, without dropping the node itself', async () => {
      store = makeStore(
        menuServiceMock([], { okey: 'aoc-menu', name: 'aoc-menu', menuItems: ['aoc-data', 'my-custom-link'] }),
        featureStoreMock([]) // 'aoc' not effective
      );
      store.setMenuName('aoc-menu');
      await TestBed.inject(ApplicationRef).whenStable();
      // The node itself (whose own key is also owned by the now-off 'aoc' block) still
      // resolves — only its children are filtered. Never gate resolution on the node's own key.
      expect(store.menu()).toBeDefined();
      expect(store.menu()?.menuItems).toEqual(['my-custom-link']);
    });

    it('always renders a tenant-authored child that no block declares', async () => {
      store = makeStore(
        menuServiceMock([], { okey: 'main_p13', name: 'main_p13', menuItems: ['my-custom-link'] }),
        featureStoreMock([]) // nothing effective
      );
      store.setMenuName('main_p13');
      await TestBed.inject(ApplicationRef).whenStable();
      expect(store.menu()?.menuItems).toEqual(['my-custom-link']);
    });

    // Gate 4, the per-row opt-out (`app-config.hiddenMenuKeys`): a single row is suppressed
    // while its owning block stays enabled — and a hidden key is filtered off the NAME list,
    // so it can never surface as a yellow «Missing:» placeholder either.
    it('drops a child listed in hiddenMenuKeys even though its owning block is effective', async () => {
      store = makeStore(
        menuServiceMock([], { okey: 'aoc-menu', name: 'aoc-menu', menuItems: ['aoc-data', 'my-custom-link'] }),
        featureStoreMock(['aoc'], ['aoc-data'])
      );
      store.setMenuName('aoc-menu');
      await TestBed.inject(ApplicationRef).whenStable();
      expect(store.menu()?.menuItems).toEqual(['my-custom-link']);
    });

    // Regression, task 12 review round 3: children of a SHARED parent are owned by different
    // blocks. `blockOfMenuKey` used to return only the FIRST declaring block in `FEATURE_BLOCKS`
    // order, so switching that one block off hid the other, still-effective blocks' entries too.
    // Fixed via `blockOwnersOfMenuKey` (multi-owner aware): visibility is "ANY declaring block is
    // effective", not just the first. Originally pinned on `aoc-menu` (`user-all`, `priv-*`); since
    // spec 1.101 phase 5 `aoc` alone declares that parent, so the shared `cms-menu` carries it:
    // `menu-all` (cms), `category-all` (category) and `tag-all` (aoc) all hang under it.
    it('keeps a child owned by a DIFFERENT, still-effective co-declarer of a shared parent, even when another declarer is switched off', async () => {
      store = makeStore(
        menuServiceMock([], {
          okey: 'cms-menu', name: 'cms-menu',
          menuItems: ['menu-all', 'category-all', 'tag-all'],
        }),
        featureStoreMock(['cms', 'category']) // 'aoc' deliberately NOT effective
      );
      store.setMenuName('cms-menu');
      await TestBed.inject(ApplicationRef).whenStable();
      // 'tag-all' (owned only by the now-off 'aoc') is dropped; the two entries owned by
      // 'cms'/'category' (both still effective) survive.
      expect(store.menu()?.menuItems).toEqual(['menu-all', 'category-all']);
    });

    // Regression, spec 1.101 phase 5 final review: since phase 5 `aoc` ALONE declares `aoc-menu`,
    // so its four hub rows are the only menu path to users, privacy, activities and the feature
    // picker. `aoc` is therefore `core: true` — fed through the REAL `effectiveFeatures` (not a
    // hand-picked Set), a stored selection without `aoc` must still render all four rows.
    // (The test above switches `aoc` off by hand; since it is core, only a rollout kill can.)
    it('keeps the aoc-menu hub rows even when the stored selection omits aoc, because aoc is core', async () => {
      const effective = effectiveFeatures({ catalogue: FEATURE_BLOCKS, rollouts: [], enabled: ['cms'], tenantId });
      store = makeStore(
        menuServiceMock([], {
          okey: 'aoc-menu', name: 'aoc-menu',
          menuItems: ['aoc-access', 'aoc-ops', 'aoc-config', 'aoc-data'],
        }),
        featureStoreMock([...effective])
      );
      store.setMenuName('aoc-menu');
      await TestBed.inject(ApplicationRef).whenStable();
      expect(store.menu()?.menuItems).toEqual(['aoc-access', 'aoc-ops', 'aoc-config', 'aoc-data']);
    });
  });
  /**
   * The fork guard (`confirmFork`). `MenuService.update()` copy-on-writes a menu doc shared with
   * other tenants and detaches this one from the shared original — legitimate, but it used to be
   * silent, and afterwards catalogue structural fixes never reach the copy. These pin the WIRING:
   * that the confirmation is asked only when a fork will really happen, and that declining it
   * actually stops the write. The decision logic itself is covered by `menu-ownership.util.spec`.
   */
  // Finance split (2026-11-10): «Finanzen» (`finance-menu`) is declared by finance, expense and cost-accounting.
  // A Buchhaltung-only tenant keeps the accordion with its own (tenant-bespoke) rows; an accordion none of whose
  // children renders is hidden instead of showing empty.
  describe('empty submenus', () => {
    const doc = (name: string, action: string, menuItems: string[] = [], url = '') =>
      ({ okey: name, name, action, url, menuItems }) as unknown as MenuItemModel;
    const financeOnly = () =>
      featureStoreMock([...effectiveFeatures({ catalogue: FEATURE_BLOCKS, rollouts: [], enabled: ['finance'], tenantId })]);

    it('a finance-only tenant sees Finanzen with its own rows', async () => {
      const list = [
        doc('finance-menu', 'sub', ['invoice-my', 'f_fees', 'f_pay', 'expenses', 'my-cost-centers']),
        doc('invoice-my', 'navigate', [], '/accounting/scs/invoice/my/c-invoice'),
        doc('f_fees', 'navigate', [], '/private/f_fees/c-contentpage'),
        doc('f_pay', 'navigate', [], '/private/f_pay/c-contentpage'),
        doc('expenses', 'navigate', [], '/expense/my/c-expense'),
        doc('my-cost-centers', 'navigate', [], '/my-cost-centers/@BOOKS@'),
      ];
      store = makeStore(menuServiceMock(list, doc('main_p13', 'main', ['finance-menu'])), financeOnly());
      store.setMenuName('main_p13');
      await TestBed.inject(ApplicationRef).whenStable();
      expect(store.menu()?.menuItems).toEqual(['finance-menu']);

      store.setMenuName('finance-menu');
      await TestBed.inject(ApplicationRef).whenStable();
      expect(store.menu()?.menuItems).toEqual(['invoice-my', 'f_fees', 'f_pay']);
    });

    it('hides a submenu with no visible child', async () => {
      const list = [
        doc('finance-menu', 'sub', ['expenses', 'my-cost-centers']),
        doc('expenses', 'navigate', [], '/expense/my/c-expense'),
        doc('my-cost-centers', 'navigate', [], '/my-cost-centers/@BOOKS@'),
        doc('empty-sub', 'sub', []),
      ];
      store = makeStore(menuServiceMock(list, doc('main_p13', 'main', ['finance-menu', 'empty-sub', 'my-custom-link'])), financeOnly());
      store.setMenuName('main_p13');
      await TestBed.inject(ApplicationRef).whenStable();
      expect(store.menu()?.menuItems).toEqual(['my-custom-link']);
    });
  });

  describe('rows with @ISSUE_URL@', () => {
    const row = { okey: 'report', name: 'report', action: 'browse', url: '@ISSUE_URL@', menuItems: [] } as unknown as MenuItemModel;
    const root = { okey: 'main_p13', name: 'main_p13', action: 'main', url: '', menuItems: ['report', 'my-custom-link'] } as unknown as MenuItemModel;

    it('are hidden without an issue url and for the class default, shown with one', async () => {
      store = makeStore(menuServiceMock([row], root));
      store.setMenuName('main_p13');
      await TestBed.inject(ApplicationRef).whenStable();
      expect(store.menu()?.menuItems).toEqual(['my-custom-link']);
      expect(store.urlTokenContext().issueUrl).toBe('');

      const config = TestBed.inject(AppStore).appConfig as unknown as { set: (c: unknown) => void };
      config.set({ issueUrl: 'https://github.com///issues/new' });
      expect(store.menu()?.menuItems).toEqual(['my-custom-link']);

      config.set({ issueUrl: 'https://github.com/openkring/okr/issues/new' });
      expect(store.menu()?.menuItems).toEqual(['report', 'my-custom-link']);
      expect(store.urlTokenContext().issueUrl).toBe('https://github.com/openkring/okr/issues/new');
    });
  });

  describe('fork guard on save', () => {
    // 'aoc-menu' is catalogue-owned AND shared with another tenant → update() would fork it.
    const sharedCatalogueDoc = { okey: 'aoc-menu', name: 'aoc-menu', tenants: [tenantId, 'scs'] };
    // A hand-written row no block declares, owned by this tenant alone → never forks.
    const ownDoc = { okey: 'my-own-row', name: 'my-own-row', tenants: [tenantId] };

    function editWith(doc: object, confirmed: boolean) {
      const menuService = menuServiceMock();
      const confirm = vi.fn().mockResolvedValue(confirmed);
      const store = makeStore(menuService, featureStoreMock(), { confirm });
      // `edit()` opens a modal; drive the store's guard directly instead — it is the unit that
      // decides, and stubbing ModalController's full lifecycle would test Ionic, not this.
      return { store, menuService, confirm, doc };
    }

    it('asks before forking a shared catalogue document', async () => {
      const { store, confirm } = editWith(sharedCatalogueDoc, true);
      const mayProceed = await store.confirmFork(sharedCatalogueDoc as never);

      expect(confirm).toHaveBeenCalledTimes(1);
      expect(mayProceed).toBe(true);
    });

    it('stops the save when the admin declines the fork', async () => {
      const { store, confirm } = editWith(sharedCatalogueDoc, false);
      const mayProceed = await store.confirmFork(sharedCatalogueDoc as never);

      expect(confirm).toHaveBeenCalledTimes(1);
      expect(mayProceed).toBe(false);
    });

    it('never interrupts an edit that will not fork', async () => {
      const { store, confirm } = editWith(ownDoc, true);
      const mayProceed = await store.confirmFork(ownDoc as never);

      expect(confirm).not.toHaveBeenCalled();
      expect(mayProceed).toBe(true);
    });

    // A catalogue-owned doc this tenant already owns ALONE is not shared, so there is nothing to
    // detach — `MenuService.update()` writes it in place and the guard must stay quiet.
    it('never interrupts an edit of a catalogue doc this tenant owns alone', async () => {
      const soleOwner = { okey: 'aoc-menu_p13', name: 'aoc-menu', tenants: [tenantId] };
      const { store, confirm } = editWith(soleOwner, true);
      const mayProceed = await store.confirmFork(soleOwner as never);

      expect(confirm).not.toHaveBeenCalled();
      expect(mayProceed).toBe(true);
    });
  });

  describe('write results (1.203): updateModel returns undefined instead of throwing', () => {
    const own = (patch: Partial<MenuItemModel> = {}): MenuItemModel =>
      ({ ...new MenuItemModel(tenantId), okey: 'my-row', name: 'my-row', tenants: [tenantId], ...patch } as MenuItemModel);
    const parent = (): MenuItemModel => own({ okey: 'my-sub', name: 'my-sub', action: 'sub', menuItems: [] });

    it('setDisabled reports false when the write failed, true when it landed', async () => {
      const menuService = menuServiceMock();
      const store = makeStore(menuService);
      menuService.update.mockResolvedValueOnce(undefined);
      expect(await store.setDisabled(own(), true)).toBe(false);
      expect(await store.setDisabled(own(), true)).toBe(true);
    });

    it('appendChild reports false when the parent write failed', async () => {
      const menuService = menuServiceMock();
      const store = makeStore(menuService);
      menuService.update.mockResolvedValueOnce(undefined);
      expect(await store.appendChild(own(), parent())).toBe(false);
      expect(await store.appendChild(own(), parent())).toBe(true);
      expect(menuService.update.mock.calls[1][0].menuItems).toEqual(['my-row']);
    });

    it('appendChild with confirmed = true does not ask again', async () => {
      const confirm = vi.fn().mockResolvedValue(false);
      const menuService = menuServiceMock();
      const store = makeStore(menuService, featureStoreMock(), { confirm });
      const shared = { ...parent(), tenants: [tenantId, 'scs'] };
      expect(await store.appendChild(own(), shared, true)).toBe(true);
      expect(confirm).not.toHaveBeenCalled();
    });
  });

  describe('isPlacementParent (new-page dialog «Unter», spec 1.203 §5.5)', () => {
    it('keeps a deactivated sub and drops one hidden by hiddenMenuKeys', () => {
      const store = makeStore(menuServiceMock(), featureStoreMock([], ['hidden-sub']));
      const sub = (name: string, patch: Partial<MenuItemModel> = {}): MenuItemModel =>
        ({ ...new MenuItemModel(tenantId), name, action: 'sub', ...patch } as MenuItemModel);
      expect(store.isPlacementParent(sub('draft-sub', { isDisabled: true }))).toBe(true);
      expect(store.isPlacementParent(sub('hidden-sub'))).toBe(false);
    });

    it('drops a sub that opens the default books while the app has none', () => {
      const store = makeStore();
      const books = { ...new MenuItemModel(tenantId), name: 'my-books', action: 'sub', url: '/private/accounting/@BOOKS@' } as MenuItemModel;
      expect(store.isPlacementParent(books)).toBe(false);
    });
  });
});
