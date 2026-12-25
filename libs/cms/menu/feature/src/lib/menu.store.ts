import { computed, effect, inject, Injectable, Injector } from '@angular/core';
import { rxResource, toSignal, toObservable } from '@angular/core/rxjs-interop';
import { MenuController, ModalController, PopoverController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withHooks, withMethods, withProps, withState } from '@ngrx/signals';
import { Router } from '@angular/router';
import { Browser } from '@capacitor/browser';
import { from, Observable, of } from 'rxjs';
import { map, switchMap } from 'rxjs/operators';

import { ENV, activeFirebaseApp } from '@okr/shared-config';
import { AppStore, SelectedBooks, withErrorState } from '@okr/shared-feature';
import { CategoryListModel, MenuItemModel } from '@okr/shared-models';
import { die, fill, nameMatches, safeStructuredClone, warn } from '@okr/shared-util-core';
import { isIosApp, AlertService, AppNavigationService, dismissOverlay, isInSplitPane, lazyService, navigateByUrl, VersionCheckService, resourceParams } from '@okr/shared-util-angular';
import { I18nService } from '@okr/shared-i18n';
import { ChatStatusService } from '@okr/shared-data-access';

import { expandMenuTokens, getIssueUrl, getRepoUrl, canSwitchMenuItem, isMenuNodeVisible, lacksTokenValue, MENU_I18N_KEYS, MenuTokenContext, resolveMenuLabelKey, resolveMenuUrl } from '@okr/cms-menu-util';

import { MenuItemsStore } from './menu-items.store';

import { AuthService } from '@okr/auth-data-access';
import { ActivityService } from '@okr/activity-data-access';

import { MenuService } from '@okr/cms-menu-data-access';
import { getTarget, isMenuItem, menuInfoKey, normalizeMenuInfo, planMenuMove, planMenuReorder } from '@okr/cms-menu-util';

import { FeatureStore } from '@okr/tenant-feature';
import { blockOwnersOfMenuKey, classifyMenuOwnership, FEATURE_INDEX } from '@okr/tenant-util';


export type MenuState = {
  searchTerm: string;
  selectedCategory: string;
  name: string;
  toggleActive: boolean; // action 'toggle' only: whether the toggled state is currently active (drives icon/label)
};

export const initialState: MenuState = {
  searchTerm: '',
  selectedCategory: 'all',
  name: '',
  toggleActive: false,
};

/** The per-row gates of `MenuStore.isVisible` (hidden key, missing token value, owning feature block). */
function rowGate(store: {
  featureStore: InstanceType<typeof FeatureStore>; selectedBooks: SelectedBooks; appStore: InstanceType<typeof AppStore>;
}): (key: string, item: MenuItemModel | undefined) => boolean {
  const hiddenKeys = store.featureStore.hiddenMenuKeys();
  const effective = store.featureStore.effective();
  const tokenCtx = {
    version: '', booksId: store.selectedBooks.current(), issueUrl: getIssueUrl(store.appStore.appConfig()?.issueUrl),
  };
  return (k, item) => {
    if (hiddenKeys.has(k)) return false;
    if (item?.url === '/billing' && isIosApp()) return false;
    if (item && lacksTokenValue(item.url ?? '', tokenCtx)) return false;
    const owners = blockOwnersOfMenuKey(FEATURE_INDEX, k);
    return owners.length === 0 || owners.some(id => effective.has(id));
  };
}

export const _MenuStore = signalStore(
  withState(initialState),
  withErrorState(),
  withProps(() => ({
    appStore: inject(AppStore),
    chatStatus: inject(ChatStatusService),
    selectedBooks: inject(SelectedBooks),
    menuService: inject(MenuService),
    // Die Menüliste selbst ist mandantenweit identisch und liegt daher in EINEM root-Store,
    // nicht in dieser je Menüknoten neu erzeugten Instanz. Siehe menu-items.store.ts.
    menuItemsStore: inject(MenuItemsStore),
    featureStore: inject(FeatureStore),
    env: inject(ENV),
    modalController: inject(ModalController),
    appNavigationService: inject(AppNavigationService),
    router: inject(Router),
    menuController: inject(MenuController),
    popoverController: inject(PopoverController),
    authService: inject(AuthService),
    activityService: inject(ActivityService),
    // Lazy: a static import here would drag matrix-js-sdk before the LCP (spec 1.49, F1).
    matrixChatService: lazyService(inject(Injector), () =>
      import('@okr/chat-data-access').then(m => m.MatrixChatService)),
    i18nService: inject(I18nService),
    versionService: inject(VersionCheckService),
    alertService: inject(AlertService),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(MENU_I18N_KEYS),
    // A menu doc is rendered as a child only when its owning feature block is effective
    // for this tenant. `tenants[]` (query-level) still decides readability; enablement
    // decides visibility on top of that (D-BB-8). `blockOwnersOfMenuKey` returns every
    // block that declares this key — a "shared parent" key like `cms-menu` is declared by
    // eight blocks (`aoc`, `cms`, `category`, …), so visibility must be "ANY owner
    // effective", not just the first — else disabling one declarer alone would also hide
    // the other, still-effective blocks' own menu entries (task 12 review round 3).
    // `[]` (no owners) means a tenant-authored menu entry — those always render.
    // Gate 4, the per-row opt-out: `app-config.hiddenMenuKeys` suppresses a single row while
    // its owning block stays ENABLED. Checked FIRST and applied to every key, including a
    // tenant-authored one (`owners.length === 0`) — "always render" above means "no block
    // gates it", not "nothing may gate it", and an admin who hides a row means it.
    //
    // This is the only suppression that sticks. The three data-level ones are all reverted by
    // the next picker save of the block (`planMenuOps` is additive: `needsTenant`,
    // `missingChildren`, and the `isArchived` branch), and removing the tenant from the row's
    // `tenants[]` does not even hide it meanwhile — it renders the yellow «Missing:»
    // placeholder, which is what the 67 dangling references of 2026-09-16 are. `app-config`
    // is never written by the seeder, so a key held there survives every save.
    //
    // Filtering happens on the NAME list (see `menuItem` below), so a hidden key never
    // reaches the renderer and cannot produce a «Missing:» placeholder of its own.
    // A row that opens the default books ('@BOOKS@') or the page for reporting errors ('@ISSUE_URL@') is hidden
    // while the app has none. And ANY submenu
    // (`sub`) none of whose children would render is hidden too (`isMenuNodeVisible`): the accounting menu of
    // a tenant without books, «Finanzen» of a tenant with neither Spesen nor Kostenrechnung (finance split,
    // 2026-11-10) — an empty accordion is a dead row.
    isVisible: (key: string): boolean => {
      const all = store.menuItemsStore.menuItems() ?? [];
      const byName = (name: string): MenuItemModel | undefined => all.find(i => i.name === name);
      return isMenuNodeVisible(key, byName, rowGate(store));
    },
    /**
     * Whether the new-page dialog may offer this entry as «Unter» parent (spec 1.203 §5.5: every sub the
     * tenant can see). The per-row gates of `isVisible` (hidden key, missing `@BOOKS@`/`@ISSUE_URL@` value,
     * owning feature block) apply; `isDisabled` does NOT — a deactivated sub is still a place to prepare a
     * page in. The empty-accordion rule is skipped too: the new entry is what fills it.
     */
    isPlacementParent: (item: MenuItemModel): boolean => rowGate(store)(item.name, item),
  })),
  withProps((store) => ({
    // Chat half of the badge. The task half comes from AppStore.openTaskCount (see
    // notificationCount below) — the single source shared with the PWA app-icon badge,
    // so the two can no longer disagree about what counts as a notification.
    chatUnreadResource: rxResource({
      params: resourceParams(() => ({
        name: store.name(),
        personKey: store.appStore.currentUser()?.personKey,
        // «Alle stummschalten» is per tenant app (spec 1.109 §9).
        tenantId: store.appStore.tenantId(),
        // 1.107: while chat is blocked for this person the badge is 0 and the (lazy) chat
        // service is never touched — no chunk load, no Matrix connection.
        blocked: store.chatStatus.isEffectivelyBlocked(store.appStore.currentUser()?.personKey),
        // With chat switched off in-app only support and Notfall rooms count (1.241 §9).
        isChatOn: store.appStore.isInAppOn('chat'),
      })),
      stream: ({ params }): Observable<number> => {
        const { name, personKey, tenantId, blocked, isChatOn } = params;
        // Only activate a real subscription for the dashboard menu item.
        // All other menu instances return 0 immediately — no Matrix connection.
        if (name !== 'dashboard' || !personKey || blocked) return of(0);

        return from(store.matrixChatService()).pipe(
          // Muted rooms do not count towards the badge (spec 1.109 §9).
          switchMap(svc => svc.unmutedUnreadCount$(tenantId, isChatOn))
        );
      }
    }),
  })),

  withComputed((store) => {
    return {
      menuItems: computed(() => store.menuItemsStore.menuItems()),
      menuItemsCount: computed(() => store.menuItemsStore.menuItems()?.length ?? 0),
      filteredMenuItems: computed(() => 
        store.menuItemsStore.menuItems()?.filter((menuItem: MenuItemModel) => 
          nameMatches(menuItem.index, store.searchTerm()) && 
          nameMatches(menuItem.action, store.selectedCategory())   
      )),
      // The single computed the recursive `Menu` component reads (`menu.ts`'s
      // `menuItem`), for every node in the tree including the tenant's root menu
      // (`main_<tenantId>`, resolved the same way from `okr-root.ts`). Filtering here
      // only drops entries from THIS node's `menuItems` (its children) — it never gates
      // resolution of the node itself, so the root lookup always still resolves.
      menu: computed(() => {
        // Nachschlagen in der geteilten Liste statt eigener Ressource. `MenuService.read(name)`
        // ist `findByKey(this.list(), name, 'name')`, abonniert also dieselbe mandantenweite
        // Abfrage und filtert clientseitig — je Menüknoten ein weiteres Abonnement. Nach dem
        // Herauslösen der Liste blieben davon am 2026-08-29 noch 86 übrig (von zuvor 170).
        const name = store.name();
        const item = name ? store.menuItemsStore.menuItems()?.find(i => i.name === name) : undefined;
        if (!item?.menuItems?.length) return item;
        const menuItems = item.menuItems.filter(store.isVisible);
        if (menuItems.length === item.menuItems.length) return item;
        return { ...item, menuItems };
      }),
      currentUser: computed(() => store.appStore.currentUser()),
      tenantId: computed(() => store.appStore.tenantId()),
      isMenuLoading: computed(() => store.menuItemsStore.isLoading()),
      isLoading: computed(() => store.menuItemsStore.isLoading()),
      // Chat unread + open assigned tasks + unanswered invitations. The dashboard menu item is
      // the only one that subscribes to chat, so every other instance contributes 0 there; gate
      // the other halves on the same name so a non-dashboard menu never shows a badge either.
      notificationCount: computed(() =>
        (store.chatUnreadResource.value() ?? 0) +
        (store.name() === 'dashboard' ? store.appStore.openTaskCount() + store.appStore.openInvitationCount() : 0)),
    };
  }),

  withProps((store) => ({
    translatedMenuLabel: toSignal(
      toObservable(computed(() => {
        const item = store.menu();
        // toggle items show labelAlt while active; base label otherwise
        const useAlt = item?.action === 'toggle' && store.toggleActive();
        const menuLabel = (useAlt ? (item?.labelAlt ?? item?.label) : item?.label) ?? '';
        const key = resolveMenuLabelKey(menuLabel, {
          version: store.versionService.getCurrentVersion(), releaseDate: store.versionService.getCurrentReleaseDate(),
        });
        // read here so a label carrying '@APP_DOMAIN@' / '@WEB_DOMAIN@' re-renders once app-config lands
        return { key, appDomain: store.appStore.appConfig()?.appDomain ?? '' };
      }, { equal: (a, b) => a.key === b.key && a.appDomain === b.appDomain })).pipe(
        switchMap(({ key, appDomain }) => store.i18nService.translate(key).pipe(map(text => ({ text, appDomain })))),
        // A translation VALUE may carry a token too (`item.accounting-menu` = "@TID_UPPER@
        // Buchhaltung"), so expand once more on the translated text. Token-free text passes
        // through unchanged.
        map(({ text, appDomain }) => expandMenuTokens(text, {
          version: store.versionService.getCurrentVersion(), releaseDate: store.versionService.getCurrentReleaseDate(),
          tenantId: store.appStore.tenantId(), booksId: store.selectedBooks.current(), appDomain,
        }).trim()),
      ),
      { initialValue: '' }
    ),
    /** The row's info as HTML: an '@…' key is translated (its value may be HTML); '' = no info icon. */
    translatedMenuInfo: toSignal(
      toObservable(computed(() => normalizeMenuInfo(store.menu()?.info))).pipe(
        switchMap(info => {
          const key = menuInfoKey(info);
          return key ? store.i18nService.translate(key) : of(info);
        }),
      ),
      { initialValue: '' }
    ),
  })),

  withMethods((store) => {
    return {
      reload() {
        store.menuItemsStore.reload();
      },

      /******************************** setters (filter) ******************************************* */
      setSearchTerm(searchTerm: string) {
        patchState(store, { searchTerm });
      },

      setSelectedCategory(selectedCategory: string) {
        patchState(store, { selectedCategory });
      },

      setToggleActive(toggleActive: boolean) {
        patchState(store, { toggleActive });
      },

      /**
       * Updates the menu name which triggers the loading of the menu.
       * @param name the key of the menu
       */
      setMenuName(name: string) {
        patchState(store, { name });
      },

      /******************************** setters (filter) ******************************************* */
      getTags(): string {
        return store.appStore.getTags('menuitem');
      },

      getRoles(): CategoryListModel {
        return store.appStore.getCategory('roles');
      },

      getTypes(): CategoryListModel {
        return store.appStore.getCategory('menu_action');
      },

      /** The layouts a main menu can have; the category is seeded after the release that ships them. */
      getMenuTypes(): CategoryListModel {
        return store.appStore.getCategory('menu_type');
      },
      
      /******************************* actions *************************************** */
      async delete(menuItem?: MenuItemModel, readOnly = true): Promise<void> {
        if (!readOnly && menuItem) {
          store.clearError();
          try {
            await store.menuService.delete(menuItem);
            store.menuItemsStore.reload();
          } catch (error) {
            store.setError(store.i18n.error_delete());
            throw error;
          }
        }
      },
      
      async edit(menuItem?: MenuItemModel, readOnly = true): Promise<void> {
        // we need to clone the menuItem to avoid changing the original object (NG0100: ExpressionChangeAfterItHasBeenCheckedError)
        const _menuItem = safeStructuredClone(menuItem) ?? new MenuItemModel(store.env.tenantId);
        const { MenuModal } = await import('./menu.modal');
        const modal = await store.modalController.create({
          component: MenuModal,
          componentProps: {
            menuItem: _menuItem,
            currentUser: store.currentUser(),
            tagModel: 'menuitem',
            roles: this.getRoles(),
            types: this.getTypes(),
            readOnly,
          }
        });
        modal.present();
        const { data, role } = await modal.onWillDismiss();
        if (role !== 'confirm' || !data || readOnly) return;
        if (!isMenuItem(data, store.env.tenantId)) return;

        const isUpdate = menuItem !== undefined;
        if (isUpdate && !await this.confirmFork(data)) return;

        store.clearError();
        try {
          await (isUpdate ? store.menuService.update(data) : store.menuService.create(data, store.currentUser()));
          store.menuItemsStore.reload();
        } catch (error) {
          store.setError(store.i18n.error_save());
          throw error;
        }
      },

      /**
       * Drag-and-drop reorder of one parent's visible children (sitemap). Hidden children keep
       * their slots (`planMenuReorder`). A shared parent is forked by `MenuService.update()`, so
       * the admin confirms that first.
       */
      async reorderChildren(parent: MenuItemModel, visibleNames: string[], from: number, to: number): Promise<void> {
        const menuItems = planMenuReorder(parent, visibleNames, from, to);
        if (!menuItems) return;
        if ((parent.tenants?.length ?? 0) > 1 && !await this.confirmFork(parent)) return;
        store.clearError();
        try {
          await store.menuService.update({ ...parent, menuItems }, store.currentUser());
          store.menuItemsStore.reload();
        } catch (error) {
          store.setError(store.i18n.error_save());
          throw error;
        }
      },

      /**
       * Drag-and-drop move of a menu entry from one parent menu to another (sitemap). Writes the
       * target first, then the source, so a failure in between duplicates the entry rather than
       * losing it; there is no rollback. One combined confirmation (`confirmMove`).
       */
      async moveChild(item: MenuItemModel, fromParent: MenuItemModel, toParent: MenuItemModel, toVisibleNames: string[], index: number): Promise<void> {
        const plan = planMenuMove(item.name, fromParent, toParent, toVisibleNames, index);
        if (!plan) return;
        if (!await this.confirmMove(item, [fromParent, toParent])) return;
        store.clearError();
        try {
          await store.menuService.update({ ...toParent, menuItems: plan.to }, store.currentUser());
          await store.menuService.update({ ...fromParent, menuItems: plan.from }, store.currentUser());
          store.menuItemsStore.reload();
        } catch (error) {
          store.setError(store.i18n.error_save());
          store.menuItemsStore.reload();
          throw error;
        }
      },

      /**
       * Appends an existing entry at the end of `toParent` (new-page dialog, spec 1.203 §5.5). Same
       * confirmation as a move (`confirmMove`) unless `confirmed` says the caller already asked; a parent
       * shared with other tenants is forked by `MenuService.update()`.
       * @returns false when the admin cancelled or the write failed (`updateModel` toasts and returns
       * undefined instead of throwing); true once the parent is written.
       */
      async appendChild(item: MenuItemModel, toParent: MenuItemModel, confirmed = false): Promise<boolean> {
        if (!confirmed && !await this.confirmMove(item, [toParent])) return false;
        const menuItems = [...(toParent.menuItems ?? []).filter(name => name !== item.name), item.name];
        store.clearError();
        try {
          const key = await store.menuService.update({ ...toParent, menuItems }, store.currentUser());
          store.menuItemsStore.reload();
          return !!key;
        } catch (error) {
          store.setError(store.i18n.error_save());
          throw error;
        }
      },

      /**
       * Sitemap switch «Aktiv»: deactivates (`isDisabled: true`) or re-activates a menu entry. A
       * catalogue-shared document is forked by `MenuService.update()`, so the admin confirms that first.
       * Re-activating writes `isDisabled: false` (`updateModel` merges, so a dropped key would stay;
       * `false` is active everywhere the flag is read).
       * @returns false when the admin cancelled or the write failed.
       */
      async setDisabled(item: MenuItemModel, disabled: boolean): Promise<boolean> {
        if (!canSwitchMenuItem(item, store.env.tenantId)) return false;
        const ownership = classifyMenuOwnership(item, store.env.tenantId, FEATURE_INDEX);
        if (ownership.willFork) {
          const message = fill(store.i18n.disable_fork_confirm(), {
            name: item.name,
            forkKey: ownership.forkTargetKey ?? '',
            blocks: ownership.owners.join(', '),
          });
          if (!await store.alertService.confirm(message, true)) return false;
        }
        store.clearError();
        try {
          // updateModel catches a failed write itself (toast) and returns undefined
          const key = await store.menuService.update({ ...item, isDisabled: disabled }, store.currentUser());
          store.menuItemsStore.reload();
          return !!key;
        } catch (error) {
          store.setError(store.i18n.error_save());
          throw error;
        }
      },

      /**
       * One confirmation for a move: names the parents that will be forked (shared with other
       * tenants) and warns when the item or a parent is catalogue-owned.
       * @returns true when nothing needs confirming or the admin accepted.
       */
      async confirmMove(item: MenuItemModel, parents: MenuItemModel[]): Promise<boolean> {
        const forkKeys: string[] = [];
        let catalogue = false;
        for (const model of [item, ...parents]) {
          const ownership = classifyMenuOwnership(model, store.env.tenantId, FEATURE_INDEX);
          if (ownership.kind !== 'tenant-owned') catalogue = true;
          if (model !== item && ownership.willFork) forkKeys.push(ownership.forkTargetKey ?? model.name);
        }
        if (forkKeys.length === 0 && !catalogue) return true;

        const paragraphs: string[] = [];
        if (forkKeys.length > 0) paragraphs.push(fill(store.i18n.move_fork_confirm(), { names: forkKeys.join(', ') }));
        if (catalogue) paragraphs.push(store.i18n.move_catalogue_warning());
        return await store.alertService.confirm(paragraphs.join('\n\n'), true);
      },

      /**
       * GUARD — `MenuService.update()` copy-on-writes a menu document shared with other tenants
       * and detaches this tenant from the shared original (D-BB-8).
       *
       * Forking is a legitimate operation: it is how a tenant customises a catalogue-owned row.
       * But it used to happen SILENTLY, and its cost is invisible from the edit form — catalogue
       * structural fixes (`url`/`action`/`roleNeeded`) never reach the copy again, so the row
       * quietly stops tracking the catalogue and nothing says so until «Struktur übernehmen»
       * reports drift months later. Name the cost and the resulting doc id, then let the admin
       * decide; this deliberately does NOT block the edit.
       *
       * `classifyMenuOwnership` mirrors `update()`'s own fork condition rather than restating it,
       * so this can never warn about a fork that will not happen — or stay silent about one that
       * will.
       *
       * @returns true when the save may proceed (no fork, or the admin accepted it).
       */
      async confirmFork(data: MenuItemModel): Promise<boolean> {
        const ownership = classifyMenuOwnership(data, store.env.tenantId, FEATURE_INDEX);
        if (!ownership.willFork) return true;

        const message = fill(store.i18n.fork_confirm(), {
          name: data.name,
          forkKey: ownership.forkTargetKey ?? '',
          blocks: ownership.owners.join(', '),
        });
        return await store.alertService.confirm(message, true);
      },

      /**
       * @param fromContextMenu the item was chosen in a context menu (popover). A page it opens is
       *   a step away from the current page, so the history keeps the current page underneath and
       *   the target page's close button (`AppNavigationService.back()`) returns to it. From the
       *   main menu a page starts a fresh history. Non-navigating items leave the history alone.
       */
      async select(menuItem: MenuItemModel, fromContextMenu = false): Promise<void> {
        try {
          if (menuItem.action === 'navigate') {
            if (fromContextMenu) {
              store.appNavigationService.resetLinkHistory(store.router.url);
              store.appNavigationService.pushLink(menuItem.url);
            } else {
              store.menuItemsStore.noteSelected(menuItem.name);
              store.appNavigationService.resetLinkHistory(menuItem.url);
            }
          }
          switch(menuItem.url) {
            case '/auth/login':
              await this.login();
              break;
            case '/auth/logout':
              await this.logout();
              break;
            default: {
              const currentPath = store.router.url.split('?')[0];
              if (menuItem.url === currentPath && menuItem.url.includes('/chat/')) {
                // Already on the chat page: toggle the room list instead of navigating
                const matrix = await store.matrixChatService();
                matrix.toggleRoomList();
              } else {
                await this.selectMenuItem(store.router, menuItem);
              }
            }
          }
          if (!isInSplitPane()) store.menuController.close('main');
        }
        catch(ex) {
          warn('MenuStore.select: ' + ex);
        }
      },

      async login(): Promise<void> {
        const menuItem = store.menu();
        if (menuItem) {
          await navigateByUrl(store.router, menuItem.url, menuItem.data);
        } else {
          warn('MenuStore.login: MenuItem missing');
        }
      },

      async logout(): Promise<void> {
        const email = store.appStore.loginEmail() ?? '';
        await store.activityService.logAuth('logout', 'on menu: ' + email); // user still authenticated here; errors are swallowed
        const loggedOut = await store.authService.logout(store.currentUser());
        if (loggedOut) await navigateByUrl(store.router, '/auth/login', store.menu()?.data);
      },

      /**
       * Fire `ui.menuCalled` for a menu item whose action is 'workflow'.
       *
       * `sourceName` is deliberately NOT sent: the callable reads the name from the menuItem
       * document. Sending it would let any signed-in client fire any rule of its own tenant by
       * inventing a name in the payload — the one security-relevant requirement of the spec.
       *
       * Errors are logged, never thrown: a failed trigger must not break navigation, and the
       * cooldown path does not throw at all (it returns { skipped: 'cooldown' }).
       */
      async emitUiEvent(menuItem: MenuItemModel): Promise<void> {
        if (!menuItem.okey) return;
        try {
          const { getFunctions, httpsCallable } = await import('firebase/functions');
          const fn = httpsCallable<{ tenantId: string; kind: string; sourceKey: string; linkKey: string }, unknown>(
            getFunctions(activeFirebaseApp(), 'europe-west6'), 'emitUiEvent',
          );
          await fn({
            tenantId: store.appStore.tenantId(),
            kind: 'menu',
            sourceKey: menuItem.okey,
            linkKey: menuItem.url ?? '',
          });
        } catch (ex) {
          warn('MenuStore.emitUiEvent: ' + ex);
        }
      },

      /**
       * The token context for a url. A url may carry a dynamic token so the menu document does
       * not hardcode data that already lives elsewhere — '@REPO_URL@' / '@ISSUE_URL@' (app-config) for a
       * `browse` item, '@TID@' (the running tenant) for a `navigate` item that points at a
       * per-tenant record, e.g. '/album/@TID@-album/c-album'.
       */
      urlTokenContext(): MenuTokenContext {
        const config = store.appStore.appConfig();
        return {
          version: store.versionService.getCurrentVersion(),
          repoUrl: getRepoUrl(config.gitOrg, config.gitRepo),
          issueUrl: getIssueUrl(config.issueUrl),
          tenantId: store.appStore.tenantId(),
          // the selected books (SelectedBooks), else the default books — never the tenant id
          booksId: store.selectedBooks.current(),
        };
      },

      async selectMenuItem(router: Router, menuItem: MenuItemModel): Promise<void> {
        switch (menuItem.action) {
          case 'browse': {
            const url = resolveMenuUrl(menuItem.url, this.urlTokenContext());
            await Browser.open({ url, windowName: getTarget(menuItem) });
            break;
          }
          case 'navigate':
            // Expanded like a 'browse' url: before '@TID@' existed only 'browse' resolved
            // tokens, so a token in a navigate url was routed to verbatim and 404ed.
            await navigateByUrl(router, resolveMenuUrl(menuItem.url, this.urlTokenContext()), menuItem.data);
            break;
          case 'call':
          case 'toggle': // like 'call' — the hosting feature flips the state in its onPopoverDismiss handler
          case 'workflow': // like 'call' at the dispatch level; the event fires AFTER the dismissal
            // ion-popover's own dismissOnSelect can win this race and close first; the controller then
            // rejects with 'overlay does not exist'. Unawaited it escaped select()'s try/catch (SCS-5G).
            await dismissOverlay(store.popoverController, menuItem.url);
            // Decision O3 (spec 2026-08-29 §3): a call item opts into a workflow trigger by BEING
            // action 'workflow', not by carrying a marker. So every existing 'call' item is
            // untouched by construction — enforced by the data model, not by a convention — and
            // the intent is visible both in the menu editor and in this switch.
            if (menuItem.action === 'workflow') await this.emitUiEvent(menuItem);
            break;
          default:
            die('MenuStore.selectMenuItem: invalid MenuAction=' + menuItem.action);
        }
      },

      getTitleLabel(readOnly: boolean, key?: string): string {
        if (readOnly) {
          return store.i18n.view();
        }
        if (key && key.length > 0) {
          return store.i18n.edit();
        } else {
          return store.i18n.create();
        }
      },
    }
  }),
  // Ein Ladefehler der geteilten Menüliste wird hier in den Fehlerzustand dieses Knotens
  // gespiegelt, damit die Oberfläche dieselbe Meldung zeigt wie vor der Aufteilung.
  withHooks({
    onInit(store) {
      effect(() => {
        if (store.menuItemsStore.hasLoadError()) {
          store.setError(store.i18n.error_load());
        }
      });
    },
  }),
);


@Injectable({
  providedIn: 'root'
})
export class MenuStore extends _MenuStore {
  constructor() {
    super();
  }
}