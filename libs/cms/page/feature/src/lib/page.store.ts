import { computed, ErrorHandler, inject, Injectable, Injector } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { AlertController, ModalController, ToastController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { Router } from '@angular/router';
import { combineLatest, firstValueFrom, of } from 'rxjs';
import { catchError, map, switchMap } from 'rxjs/operators';

import { AppStore, withErrorState } from '@okr/shared-feature';
import { AppConfig, CategoryItemModel, CategoryListModel, PageModel, SectionModel } from '@okr/shared-models';
import { belongsToTenant, chipMatches, debugItemLoaded, debugListLoaded, debugMessage, die, nameMatches, generateRandomString, getImgixUrlWithAutoParams, debugData, getTodayStr, DateFormat } from '@okr/shared-util-core';
import { okrPrompt, confirm, downloadTextFile, error, exportCsv, getExportFileName, navigateByUrl, resourceParams, showToast } from '@okr/shared-util-angular';
import { I18nService } from '@okr/shared-i18n';

import { PageService } from '@okr/cms-page-data-access';
import { SectionSelectModal } from '@okr/cms-section-feature';
import { SectionService } from '@okr/cms-section-data-access';
import { findSectionIndex, getPageTitle, isPage, newAppMenuEntry, newWebPageNode, PAGE_I18N_KEYS, PageEditResult, PageMenuPlacement, PageMenuTarget, PlacementParentOption } from '@okr/cms-page-util';
import { MenuService } from '@okr/cms-menu-data-access';
import { MenuStore } from '@okr/cms-menu-feature';
import { appParentOptions, resolveMenuLabelKey } from '@okr/cms-menu-util';
import { WebsiteService } from '@okr/cms-website-data-access';
import { findNode, insertNode, slugForSite, webParentOptions } from '@okr/cms-website-util';
import { copySection } from '@okr/cms-section-util';

import { DocGenerationService } from '@okr/content-pdf-template-data-access';
import { PagePrintService } from './page-print.service';

export type PageState = {
  pageId: string;
  sectionId: string;
  /** the full list is loaded only for the screen that shows it, see loadList() */
  listRequested: boolean;

  // filters
  searchTerm: string;
  selectedTag: string;
  selectedType: string;
  selectedState: string;
};

export const initialState: PageState = {
  pageId: '',
  sectionId: '',
  listRequested: false,

  // filters
  searchTerm: '',
  selectedTag: '',
  selectedType: 'all',
  selectedState: 'all'
};

export const _PageStore = signalStore(
  withState(initialState),
  withErrorState(),
  withProps(() => ({
    appStore: inject(AppStore),
    pageService: inject(PageService),
    sectionService: inject(SectionService),
    modalController: inject(ModalController),
    alertController: inject(AlertController),
    toastController: inject(ToastController),
    docGenerationService: inject(DocGenerationService),
    pagePrintService: inject(PagePrintService),
    router: inject(Router),
    i18nService: inject(I18nService),
    menuService: inject(MenuService),
    websiteService: inject(WebsiteService),
    errorHandler: inject(ErrorHandler),
    // MenuStore is root-provided; resolved on use so a page view does not construct it
    injector: inject(Injector)
  })),
  withComputed((state) => {
    return {
      tenantId: computed(() => state.appStore.tenantId()),
      currentUser: computed(() => state.appStore.currentUser()),
      showDebugInfo: computed(() => state.appStore.showDebugInfo()),
      imgixBaseUrl: computed(() => state.appStore.services.imgixBaseUrl()),
    };
  }),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(PAGE_I18N_KEYS),
  })),
  withProps((store) => ({
    pagesResource: rxResource({
      // Schlüssel ist die IDENTITÄT des Benutzers, nicht das Objekt: `currentUser` kommt aus
      // einem Firestore-Live-Stream und bekommt bei jeder Aktualisierung (Rollen, Profil, Auth)
      // eine neue Referenz. Als Objekt im Schlüssel liess das die Ressource jedes Mal komplett
      // neu anlaufen — gemessen dreimal pro Seitenaufruf (Befund B5).
      // listRequested false = idle: a page view needs its own page only, not every page of the tenant.
      params: resourceParams(() => store.listRequested() ? { userKey: store.currentUser()?.okey ?? '' } : undefined),
      stream: () => {
        const currentUser = store.currentUser();
        return store.pageService.list().pipe(
          debugListLoaded<PageModel>('PageStore.pages', currentUser),
          catchError(error => {
            debugData('PageStore.pagesResource: stream error', error, currentUser);
            store.setError(store.i18n.error_load());
            return of([] as PageModel[]);
          })
        );
      }
    }),
    pageResource: rxResource({
      params: resourceParams(() => ({
        pageId: store.pageId(),
        userKey: store.currentUser()?.okey ?? ''
      })),
      stream: ({ params }) => {
        const currentUser = store.currentUser();
        if (!params.pageId || params.pageId.length === 0) {
          return of({ page: undefined, sections: [] });
        }
        return store.pageService.read(params.pageId).pipe(
          debugItemLoaded<PageModel>(`PageStore.pageResource (page only)`, currentUser),
          map(page => {
            // A page is read BY DOCUMENT ID, which bypasses the `tenants array-contains`
            // filter, and `pages` is world-readable in firestore.rules (the anonymous
            // landing needs it). Without this check a shared/foreign page id — e.g. the
            // catalogue route `news_@TID@` falling back to another tenant's doc — renders
            // another tenant's content. Treat "not mine" as "not found".
            if (page && !belongsToTenant(page, store.tenantId())) {
              debugData('PageStore.pageResource: page belongs to another tenant', { page: page.okey, tenants: page.tenants }, currentUser);
              return undefined;
            }
            return page;
          }),
          switchMap(page => {
            if (!page || !page.sections || page.sections.length === 0) {
              debugData('PageStore.pageResource: No sections to load', { page: page?.okey, sectionCount: page?.sections?.length }, currentUser);
              return of({ page, sections: [] as SectionModel[] });
            }
            debugData('PageStore.pageResource: Loading sections', { page: page.okey, sectionIds: page.sections }, currentUser);
            // Load all sections for this page - use combineLatest to get live updates
            const sectionObservables = page.sections.map(sectionId =>
              store.sectionService.read(sectionId.replace('@TID@', store.tenantId()))
            );
            return combineLatest(sectionObservables).pipe(
              map(sections => {
                // Same reason as the page check above: sections are resolved by key, so
                // `tenants` is never filtered for us. Drop anything this tenant does not own.
                const filteredSections = sections.filter(
                  (s): s is SectionModel => belongsToTenant(s, store.tenantId())
                );
                debugData('PageStore.pageResource: Sections loaded', {
                  page: page.okey,
                  requestedCount: page.sections.length,
                  loadedCount: filteredSections.length,
                  sectionIds: filteredSections.map(s => s.okey)
                }, currentUser);
                return {
                  page,
                  sections: filteredSections
                };
              })
            );
          }),
          catchError(error => {
            debugData('PageStore.pageResource: stream error', error, currentUser);
            store.setError(store.i18n.error_load());
            return of({ page: undefined, sections: [] as SectionModel[] });
          })
        );
      }
    })
  })),

  withComputed((state) => {
    const matchesFilter = (page: PageModel): boolean =>
      nameMatches(page.index, state.searchTerm()) &&
      nameMatches(page.type, state.selectedType()) &&
      nameMatches(page.state, state.selectedState()) &&
      chipMatches(page.tags, state.selectedTag());
    return {
      // pages
      pages: computed(() => state.pagesResource.value()),
      pagesCount: computed(() => state.pagesResource.value()?.length ?? 0), 
      filteredPages: computed(() => 
        state.pagesResource.value()?.filter(matchesFilter)),
      matchesFilter: computed(() => matchesFilter),
      // page
      page: computed(() => state.pageResource.value()?.page ?? undefined),
      /** the title in the page header; a page without a title shows its name */
      pageTitle: computed(() => getPageTitle(state.pageResource.value()?.page)),
      meta: computed(() => state.pageResource.value()?.page?.meta),
      sections: computed(() => state.pageResource.value()?.page?.sections ?? []),
      pageSections: computed(() => state.pageResource.value()?.sections ?? []),
      sectionTypes: computed(() => state.appStore.getCategory('section_type')),

      /** the page on screen is loading; the list has its own flag, so it never holds up a page */
      isLoading: computed(() => state.pageResource.isLoading()),
      isListLoading: computed(() => state.pagesResource.isLoading()),
    };
  }),

  withMethods((store) => {
    return {
      reset() {
        patchState(store, { ...initialState, listRequested: store.listRequested() });
      },

      /** Load all pages of the tenant. Call it from a screen that lists them; pages() stays undefined without it. */
      loadList() {
        patchState(store, { listRequested: true });
      },

      reload() {
        store.pagesResource.reload();
        store.pageResource.reload();
      },
      
      reloadCurrentPage() {
        // Force reload of the current page to get fresh data
        store.pageResource.reload();
      },
      /******************************** setters (filter) ******************************************* */
      setSearchTerm(searchTerm: string) {
        patchState(store, { searchTerm });
      },

      setSelectedTag(selectedTag: string) {
        patchState(store, { selectedTag });
      },

      setSelectedType(selectedType: string) {
        patchState(store, { selectedType });
      },

      setSelectedState(selectedState: string) {
        patchState(store, { selectedState });
      },

      /**
       * Updates the page id which triggers the loading of the page.
       * @param pageId the key of the page
       */
      setPageId(pageId: string) {
        debugMessage(`PageStore.setPageId(${pageId})`, store.currentUser());
        patchState(store, { pageId });
        // No force-reload needed: pageResource uses a live Firestore stream that updates
        // automatically. Calling reload() when pageId hasn't changed would momentarily set
        // isLoading=true, show a spinner, and destroy+recreate child components like MatrixChat.
      },

      /******************************** getters ******************************************* */
      getTags(): string {
        return store.appStore.getTags('page');
      },

      getTypes(): CategoryListModel {
        return store.appStore.getCategory('page_type');
      },

      getStates(): CategoryListModel {
        return store.appStore.getCategory('content_state');
      },

      getRoles(): CategoryListModel {
        return store.appStore.getCategory('roles');
      },

      getConfigAttribute<K extends keyof AppConfig>(key: K): AppConfig[K] {
        return store.appStore.appConfig()[key];
      },

      /** @param imgixParams overrides the extension-derived defaults, e.g. a sized variant for a blurred backdrop */
      getImgixUrl(url: string | undefined, imgixParams?: string): string | undefined {
        if (!url) return undefined;
        const imgixBaseUrl = store.imgixBaseUrl();
        return `${imgixBaseUrl}/${getImgixUrlWithAutoParams(url, imgixParams)}`;
      },

      /******************************** actions ... ******************************************* */
      /******************************** ... page-related  ******************************************* */
      /**
       * Add a new page with the given name and open the edit modal for this page.
       * @param readOnly 
       * @returns 
       */
      async add(readOnly = true, menuTarget: PageMenuTarget = 'app'): Promise<void> {
        if (readOnly) return;
        const pageName = await okrPrompt(store.alertController, store.i18n.add_label(), store.i18n.add_placeholder(), store.i18n.ok(), store.i18n.cancel());
        if (pageName) {
          const page = new PageModel(store.tenantId());
          page.name = pageName;
          await this.edit(page, readOnly, undefined, menuTarget);
        }
      },

      /** Opens the CMS help (structure, types, section colours, publishing) — the (i) button in edit mode. */
      async showCmsHelp(): Promise<void> {
        const { CmsHelpModal } = await import('./cms-help.modal');
        const modal = await store.modalController.create({ component: CmsHelpModal });
        await modal.present();
      },

      /**
       * Edit a page by opening the edit modal. If the page has no key, it will be created after saving the modal. Otherwise, the existing page will be updated.
       * @param page 
       * @param readOnly 
       * @param websiteUrl public website address of the page, shown read-only (sitemap only)
       * @param menuTarget new page only: where its deactivated menu entry goes by default (spec 1.203 §5.5)
       */
      async edit(page: PageModel, readOnly = true, websiteUrl?: string, menuTarget: PageMenuTarget = 'app'): Promise<void> {
        const { PageEditModal } = await import('./page-edit.modal');
        const isNew = page.okey === '';
        const options = isNew && !readOnly ? await this.loadPlacementOptions() : { app: [], web: [] };
        const modal = await store.modalController.create({
          component: PageEditModal,
          componentProps: {
            page,
            currentUser: store.currentUser(),
            tagModel: 'page',
            roles: this.getStates(),
            types: this.getTypes(),
            states: this.getStates(),
            websiteUrl,
            readOnly,
            menuTarget,
            appParentOptions: options.app,
            webParentOptions: options.web
          }
        });
        modal.present();
        const { data, role } = await modal.onWillDismiss<PageEditResult>();
        if (role === 'confirm' && data && !readOnly) {
          const { page: edited, placement } = data;
          if (isPage(edited, store.tenantId())) {
            store.clearError();
            let pageKey: string | undefined;
            try {
              if (isNew) {
                // a website page is public: the website renders only public pages
                if (placement?.target === 'website') edited.isPrivate = false;
                pageKey = await store.pageService.create(edited, store.currentUser());
              } else {
                await store.pageService.update(edited, store.currentUser());
              }
              this.reload();
            } catch (error) {
              store.setError(store.i18n.error_save());
              throw error;
            }
            if (pageKey && placement && placement.target !== 'none') {
              // the page is saved: a failed placement only says so, it is no save error
              try {
                await this.placeMenuEntry(pageKey, edited, placement);
              } catch (placementError) {
                store.errorHandler.handleError(placementError);
                await showToast(store.toastController, store.i18n.placement_cancelled());
              }
            }
          }
        }
      },

      /**
       * «Unter» choices of the new-page dialog: the main menu `main_<tenantId>` and its subs (labels translated),
       * and the menus of `websites/{tenantId}` — empty when the tenant has no site, which hides «Website».
       */
      async loadPlacementOptions(): Promise<{ app: PlacementParentOption[]; web: PlacementParentOption[] }> {
        const tenantId = store.tenantId();
        const [items, site] = await Promise.all([
          firstValueFrom(store.menuService.list()).catch(() => []),
          firstValueFrom(store.websiteService.read(tenantId)).catch(() => undefined),
        ]);
        let app: PlacementParentOption[] = [];
        const root = items.find(i => i.name === `main_${tenantId}`);
        if (root) {
          const labels = new Map<string, string>();
          await Promise.all(items.filter(i => i.action === 'sub').map(async (sub) => {
            const text = await firstValueFrom(store.i18nService.translate(resolveMenuLabelKey(sub.label ?? '', { version: '' }))).catch(() => '');
            labels.set(sub.name, text || sub.name);
          }));
          // every sub the tenant can see, deactivated ones included (spec 1.203 §5.5)
          const menuStore = store.injector.get(MenuStore);
          app = appParentOptions(root, items, i => i === root ? store.i18n.placement_main_menu() : labels.get(i.name) ?? i.name,
            i => menuStore.isPlacementParent(i));
        }
        const web = site && !site.isArchived ? webParentOptions(site.nav, store.i18n.placement_web_top()) : [];
        return { app, web };
      },

      /**
       * Places the deactivated menu entry of a page that was just created (spec 1.203 §5.5).
       * App: confirm first (the fork/catalogue confirmation of a move), then create the entry, then write the
       * parent. A failed parent write leaves at worst an orphan deactivated entry, which nobody sees — never a
       * parent pointing at a missing entry («Missing:» row for every member). Website: a hidden page node
       * appended to the chosen menu in the latest draft. Cancelled or impossible: the page stays saved, a toast
       * says so. A thrown write error propagates; the caller logs it and shows the toast.
       */
      async placeMenuEntry(pageKey: string, page: PageModel, placement: PageMenuPlacement): Promise<void> {
        const tenantId = store.tenantId();
        const label = placement.label.trim() || page.title || page.name;
        if (placement.target === 'app') {
          const items = await firstValueFrom(store.menuService.list());
          const parent = items.find(i => i.name === placement.parentId);
          const entry = newAppMenuEntry(pageKey, page, label, tenantId);
          const menuStore = store.injector.get(MenuStore);
          if (!parent || !await menuStore.confirmMove(entry, [parent])) {
            await showToast(store.toastController, store.i18n.placement_cancelled());
            return;
          }
          // createModel / updateModel catch a failed write (error toast) and return undefined instead of throwing
          if (!await store.menuService.create(entry, store.currentUser())
            || !await menuStore.appendChild(entry, parent, true)) {
            await showToast(store.toastController, store.i18n.placement_cancelled());
          }
        } else if (placement.target === 'website') {
          const site = await firstValueFrom(store.websiteService.read(tenantId));
          const parentId = placement.parentId || null;
          // the site may have been archived since the dialog opened: an archived site is not published
          if (!site || site.isArchived || (parentId !== null && findNode(site.nav, parentId)?.type !== 'menu')) {
            await showToast(store.toastController, store.i18n.placement_cancelled());
            return;
          }
          const node = newWebPageNode(pageKey, label, slugForSite(site, label));
          if (!await store.websiteService.saveTree(site, { nav: insertNode(site.nav, parentId, node) }, store.currentUser())) {
            await showToast(store.toastController, store.i18n.placement_cancelled());
          }
        }
      },

      /**
       * Deletes the given page after asking for confirmation.
       * @param page 
       * @param readOnly 
       * @returns 
       */
      async delete(page: PageModel, readOnly = true): Promise<void> {
        if (readOnly) return;
        const result = await confirm(store.alertController, store.i18n.delete_confirm(), store.i18n.ok(), store.i18n.cancel(), true);
        if (result === true) {
          store.clearError();
          try {
            await store.pageService.delete(page, store.currentUser());
            this.reload();
          } catch (error) {
            store.setError(store.i18n.error_delete());
            throw error;
          }
        }
      },

      /******************************** ... section-related ******************************************* */
      /**
       * Deletes the section with sectionKey from the current Page. Nothing is saved when the page does not list it.
       * @param sectionKey the id of the section to remove.
       */
      async removeSectionById(sectionKey: string): Promise<void> {
        const page = store.page() ?? die('PageStore.deleteSectionFromPage: page is mandatory.');
        const index = findSectionIndex(page.sections, sectionKey, store.tenantId());
        if (index < 0) return; // not on this page: splice(-1) would remove the last section
        const sections = page.sections.filter((_, i) => i !== index);
        store.clearError();
        try {
          await store.pageService.update({ ...page, sections }, store.currentUser());
          this.reloadCurrentPage();
        } catch (error) {
          store.setError(store.i18n.error_save());
          throw error;
        }
      },

     /**
       * Sort the sections of the page.
       * @returns 
       */
      async sortSections(): Promise<void> {
        if (store.sections().length === 0) {
          await confirm(store.alertController, store.i18n.sort_noSections(), store.i18n.ok(), store.i18n.cancel() );
          return;
        }
        if (store.sections().length === 1) {
          await confirm(store.alertController, store.i18n.sort_onlyOneSection(), store.i18n.ok(), store.i18n.cancel());
          return;
        }
        // convert the list of sectionKeys to a list of SectionModels
        const sections = await firstValueFrom(store.sectionService.searchByKeys(store.sections()));
        const { PageSortModal } = await import('./page-sort.modal');
        const modal = await store.modalController.create({
          component: PageSortModal,
          componentProps: {
            sections: sections
          }
        });
        modal.present();
        const { data, role } = await modal.onWillDismiss();
        if (role === 'confirm' && data) { // data = sorted list of SectionModels
          const sortedSections = (data as SectionModel[]).map((section: SectionModel) => section.okey ?? die('PageStore.sortSections: sectionKey is mandatory.'));
          const page = store.page() ?? die('PageStore.sortSections: page is mandatory.');
          page.sections = sortedSections;
          store.clearError();
          try {
            await store.pageService.update(page, store.currentUser());
            this.reloadCurrentPage();
          } catch (error) {
            store.setError(store.i18n.error_save());
            throw error;
          }
        }
      },

      /**
       * Add a new section to the page.
       */
      async addSectionById(sectionId: string): Promise<void> {
        const page = store.page();
        if (!page) return;
        page.sections.unshift(sectionId);
        store.clearError();
        try {
          await store.pageService.update(page, store.currentUser());
          this.reloadCurrentPage();
        } catch (error) {
          store.setError(store.i18n.error_save());
          throw error;
        }
      },

      /**
       * Select an existing section and add it to the page.
       * @param page the page to add the section to
       * @returns 
       */
      async selectSection(): Promise<void> {
        const page = store.page();
        if (!page) return;
        const modal = await store.modalController.create({
          component: SectionSelectModal,
          cssClass: 'modal-fullscreen'
        });
        modal.present();
        const { data, role } = await modal.onWillDismiss();
        if (role === 'confirm' && data) { // data = selected sectionKey
          await this.linkOrCopySection(data as string);
        }
      },

      /**
       * Ask whether the picked section is linked (shared with the other pages) or copied (own
       * copy for this page), then add it. A copy always gets a concrete random key and belongs
       * to the current tenant only — never the `@TID@` template of the source.
       */
      async linkOrCopySection(sectionKey: string): Promise<void> {
        const alert = await store.alertController.create({
          header: store.i18n.add_section_title(),
          message: store.i18n.add_section_message(),
          buttons: [
            { text: store.i18n.add_section_link(), role: 'link' },
            { text: store.i18n.add_section_copy(), role: 'copy' },
            { text: store.i18n.cancel(), role: 'cancel' }
          ]
        });
        await alert.present();
        const { role } = await alert.onDidDismiss();
        if (role === 'link') {
          await this.addSectionById(sectionKey);
        } else if (role === 'copy') {
          store.clearError();
          let created: string | undefined;
          try {
            const source = await firstValueFrom(store.sectionService.read(sectionKey.replace('@TID@', store.tenantId())));
            if (!source) {
              store.setError(store.i18n.error_load());
              return;
            }
            const copy = copySection(source, store.tenantId(), generateRandomString(20), store.i18n.copy_suffix());
            // createModel toasts a failed write itself and returns undefined
            created = await store.sectionService.create(copy, store.currentUser());
          } catch (error) {
            store.setError(store.i18n.error_save());
            throw error;
          }
          if (created) await this.addSectionById(created);
        }
      },

      /******************************** external  ******************************************* */
      async show(page: PageModel, readOnly = true): Promise<void> {
        if (!page.okey) return;
        //  store.appStore.appNavigationService.pushLink('page/all/c-' + store.tenantId() + '-pages');
          await navigateByUrl(store.router, `/private/${page.okey}/c-contentpage`, { readOnly });
      },

      async navigateByUrl(url: string): Promise<void> {
        await navigateByUrl(store.router, url);
      },

      /**
       * Export the currently-filtered pages. `type === 'csv'` downloads a CSV
       * (okey, name, type, state, tags); any other value downloads pretty JSON.
       */
      async export(type: string): Promise<void> {
        // offered on single pages too, where the list is not loaded
        const pages = store.filteredPages() ?? (await store.pageService.listOnce()).filter(store.matchesFilter());
        if (type === 'csv') {
          const rows = [
            ['okey', 'name', 'type', 'state', 'tags'],
            ...pages.map(p => [p.okey ?? '', p.name ?? '', p.type ?? '', p.state ?? '', p.tags ?? ''])
          ];
          await exportCsv(rows, getExportFileName('pages', 'csv'), undefined, { feature: 'cms', pii: true });
        } else {
          await downloadTextFile(JSON.stringify(pages, null, 2), getExportFileName('pages', 'json'), { feature: 'cms', pii: true });
        }
      },

      /**
       * Generate a PDF of the current page via the page-print template, using
       * client-side DOM capture of the rendered sections. `root` is the page
       * content element holding the rendered <okr-section-dispatcher> hosts;
       * `visibleSections` is exactly the list the page component rendered (already
       * filtered for accordion-nesting + state), so it lines up 1:1 with the
       * top-level hosts. On any failure, falls back to the native print dialog.
       */
      async print(root?: HTMLElement, visibleSections?: SectionModel[]): Promise<void> {
        const page = store.page() ?? die('PageStore.print: page is mandatory.');
        const sections = visibleSections ?? [];

        // Nothing printable on this page: inform the user and stop (no PDF, no
        // browser dialog). The native-print fallback is reserved for genuine
        // generation failures and the no-container case below.
        if (sections.length === 0) {
          error(store.toastController, store.i18n.print_empty());
          return;
        }
        // No rendered container handed in (should not happen in practice):
        // degrade gracefully to the browser's own print.
        if (!root) {
          console.error('PageStore.print: no renderer container available.');
          window.print();
          return;
        }

        const appConfig = store.appStore.appConfig();
        const logoUrl = `${store.appStore.services.imgixBaseUrl()}/${getImgixUrlWithAutoParams(appConfig.logoUrl)}`;
        const sourceUrl = typeof window !== 'undefined' ? window.location.href : '';

        const payload = store.pagePrintService.buildPayload(root, sections, {
          pageTitle: getPageTitle(page),
          pageSubtitle: '',
          orgName: appConfig.appName,
          logoUrl,
          sourceUrl,
          printedDate: getTodayStr(DateFormat.ViewDate),
        });

        // Generation runs on a Cloud Function and takes a few seconds — show a
        // non-blocking hint so the click feels acknowledged.
        const generating = await store.toastController.create({
          message: store.i18n.print_generating(),
          duration: 4000,
          position: 'bottom',
        });
        await generating.present();

        try {
          const result = await store.docGenerationService.generate({
            templateId: 'page-print',
            payload: payload as unknown as Record<string, unknown>,
            options: {
              outputFormat: 'pdf',
              storageMode: 'ephemeral',
              filename: `${page.name || 'page'}.pdf`,
            },
          });
          await generating.dismiss();
          if (typeof window !== 'undefined') window.open(result.url, '_blank');
        } catch (e) {
          await generating.dismiss();
          debugMessage(`PageStore.print: generation failed: ${e}`, store.currentUser());
          error(store.toastController, store.i18n.print_error());
          window.print();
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
);

@Injectable({
  providedIn: 'root'
})
export class PageStore extends _PageStore {
  constructor() {
    super();
  }
}