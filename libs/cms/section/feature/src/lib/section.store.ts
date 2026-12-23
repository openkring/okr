import { computed, ErrorHandler, inject, Injectable, Injector, Signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { AlertController, ModalController, ToastController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { Capacitor } from '@capacitor/core';
import { Geolocation, Position } from '@capacitor/geolocation';

import { catchError, firstValueFrom, of } from 'rxjs';

import { AppStore, loadPersonSelectModal, type PersonSelectResult, withErrorState } from '@okr/shared-feature';
import { ArticleSection, ButtonAction, ButtonSection, CategoryItemModel, CategoryListModel, IMAGE_CONFIG_SHAPE, ImageActionType, ListSection, PeopleSection, SectionModel, TimelineSection, PageCollection, PageModel, WebsiteCollection, WebsiteModel, articleBlocksOf } from '@okr/shared-models';
import { getSystemQuery, chipMatches, generateRandomString, debugData, debugItemLoaded, debugMessage, fill, nameMatches, sanitizeFileName, chatBlockedAlertMessage, isChatBlockedError, EMERGENCY_GROUP_KEY } from '@okr/shared-util-core';
import { DEFAULT_MIMETYPES, IMAGE_MIMETYPES } from '@okr/shared-constants';
import { confirm, downloadTextFile, exportCsv, getExportFileName, lazyService, showToast, resourceParams, notify } from '@okr/shared-util-angular';
import { FirestoreService, ChatStatusService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';

import { UploadService } from '@okr/avatar-data-access';
import { ArticleBlocksGate, ListItemService, PeopleEditorGate, SectionService, TimelineEditorGate } from '@okr/cms-section-data-access';
import { createPickedSection, offeredSectionTypes, mailBlocksFromArticle, narrowSection, resolveMailImageRefsAwaited, newArticleFrom, SECTION_STORE_I18N_KEYS, usesArticleEditor, usesPeopleEditor, usesTimelineEditor, linkedNoteText, linkedPageNames, sectionKeyForms } from '@okr/cms-section-util';
import { FILE_SOURCE_PICKER, IMAGE_REF_RESOLVER, lookupImageUrl } from '@okr/shared-config';
import { allowedSectionTypesForPage } from '@okr/cms-website-render';
import { FeatureStore } from '@okr/tenant-feature';

import { openArticleEditor, type OpenedArticleEditor } from './article-editor.loader';
import { openPeopleEditor } from './people-editor.loader';
import { openTimelineEditor } from './timeline-editor.loader';

export type Coordinates = {
  latitude: number;
  longitude: number;
};

export type SectionState = {
  sectionId: string;
  /** the full list is loaded only for the screens that show it, see loadList() */
  listRequested: boolean;

  // filters
  searchTerm: string;
  selSearchTerm: string;    // for the section select modal
  selectedTag: string;
  selectedCategory: string;
  selectedState: string;
};

export const initialState: SectionState = {
  sectionId: '',
  listRequested: false,
  searchTerm: '',
  selSearchTerm: '',
  selectedTag: '',
  selectedCategory: 'all',
  selectedState: 'all',
};

/**
 * A list section created on a group's content page (`<groupKey>_content`) starts with that group (spec 1.195 §4.1),
 * provided the prefix really is a group; any other section or page is left as it is.
 */
function withPageGroup(section: SectionModel, pageKey: string | undefined, isGroup: (key: string) => boolean): SectionModel {
  const groupKey = pageKey?.endsWith('_content') ? pageKey.slice(0, -'_content'.length) : '';
  if (section.type !== 'list' || !groupKey || !isGroup(groupKey)) return section;
  const list = section as ListSection;
  return { ...list, properties: { ...list.properties, groupKey } } as ListSection;
}

export const _SectionStore = signalStore(
  withState(initialState),
  withErrorState(),
  withProps(() => ({
    sectionService: inject(SectionService),
    featureStore: inject(FeatureStore),
    listItemService: inject(ListItemService),
    articleBlocksGate: inject(ArticleBlocksGate),
    peopleEditorGate: inject(PeopleEditorGate),
    timelineEditorGate: inject(TimelineEditorGate),
    uploadService: inject(UploadService),
    // Lazy: a static import here would drag matrix-js-sdk before the LCP (spec 1.49, F1).
    chatService: lazyService(inject(Injector), () =>
      import('@okr/chat-data-access').then(m => m.MatrixChatService)),
    appStore: inject(AppStore),
    modalController: inject(ModalController),
    alertController: inject(AlertController),
    chatStatus: inject(ChatStatusService),
    toastController: inject(ToastController),
    errorHandler: inject(ErrorHandler),
    firestoreService: inject(FirestoreService),
    i18nService: inject(I18nService),
    imageRefResolver: inject(IMAGE_REF_RESOLVER, { optional: true }),
    // the source sheet (spec 1.238); absent in hosts without a provider, which keep the plain file dialog
    filePicker: inject(FILE_SOURCE_PICKER, { optional: true }),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(SECTION_STORE_I18N_KEYS),
  })),
  withProps((store) => ({
    sectionsResource: rxResource({
      // undefined = idle: this store sits on every page, and the list is every section of the tenant
      params: () => store.listRequested() || undefined,
      stream: () => {
        return store.sectionService.list().pipe(
          catchError(error => {
            debugData('SectionStore.sectionsResource: stream error', error, store.appStore.currentUser());
            store.setError(store.i18n.error_load());
            return of([] as SectionModel[]);
          })
        );
      }
    }),

    sectionResource: rxResource({
      params: resourceParams(() => ({
        sectionId: store.sectionId(),
        currentUser: store.appStore.currentUser()
      })),
      stream: ({ params }) => {
        return store.sectionService.read(params.sectionId).pipe(
          debugItemLoaded<SectionModel>(`SectionStore.sectionResource`, params.currentUser),
          catchError(error => {
            debugData('SectionStore.sectionResource: stream error', error, params.currentUser);
            store.setError(store.i18n.error_load());
            return of(undefined);
          })
        );
      }
    })
  })),

  withComputed((state) => {
    return {
      // sections
      sections: computed(() => state.sectionsResource.value()),
      sectionsCount: computed(() => state.sectionsResource.value()?.length ?? 0),
      filteredSections: computed(() => 
        state.sectionsResource.value()?.filter((section: SectionModel) => 
          nameMatches(section.index, state.searchTerm()) && 
          nameMatches(section.type, state.selectedCategory()) &&
          chipMatches(section.tags, state.selectedTag()) &&
          nameMatches(section.state, state.selectedState())
        )),

      selFilteredSections: computed(() => 
        state.sectionsResource.value()?.filter((section: SectionModel) => 
          nameMatches(section.index, state.selSearchTerm())
        )),

      // section
      section: computed(() => state.sectionResource.value() ?? undefined),

      // others
      isLoading: computed(() => state.sectionsResource.isLoading() || state.sectionResource.isLoading()),
      // a type of a switched-off feature block is not offered (spec 1.239 §13: `vector` follows `vectordraw`)
      sectionTypes: computed(() => offeredSectionTypes(state.appStore.getCategory('section_type'), state.featureStore.isEnabled())),
      currentUser: computed(() => state.appStore.currentUser()),
      tenantId: computed(() => state.appStore.tenantId()),
      showDebugInfo: computed(() => state.appStore.showDebugInfo()),
      imgixBaseUrl: computed(() => state.appStore.env.services.imgixBaseUrl),
      }
  }),

  withMethods((store) => {
    /** a section is being opened: a second press meanwhile is ignored */
    let opening = false;
    return {
      reset() {
        patchState(store, { ...initialState, listRequested: store.listRequested() });
        this.reload();
      },

      /** Load all sections of the tenant. Call it from a screen that lists them; sections() stays undefined without it. */
      loadList() {
        patchState(store, { listRequested: true });
      },

      reload() {
        store.sectionsResource.reload();
        store.sectionResource.reload();
      },

      /******************************** setters (filter) ******************************************* */
      /**
       * Updates the page id which triggers the loading of the page.
       * @param id the key of the page
       */
      setSectionId(sectionId: string) {
        debugMessage(`SectionStore.setSectionId(${sectionId})`, store.currentUser());
        patchState(store, { sectionId });
      },

      setSearchTerm(searchTerm: string) {
        patchState(store, { searchTerm });
      },

      setSelSearchTerm(selSearchTerm: string) {   // for section select modal
        patchState(store, { selSearchTerm });
      },

      setSelectedTag(selectedTag: string) {
        patchState(store, { selectedTag });
      },

      setSelectedCategory(selectedCategory: string) {
        patchState(store, { selectedCategory });
      },

      setSelectedState(selectedState: string) {
        patchState(store, { selectedState });
      },

      /******************************** getters ******************************************* */
      getTags(): string {
        return store.appStore.getTags('section');
      },

      getTypes(): CategoryListModel {
        return store.appStore.getCategory('section_type');
      },

      getRoles(): CategoryListModel {
        return store.appStore.getCategory('roles');
      },

      /******************************** actions ******************************************* */
      /**
       * Adds a new section. `allowedTypes` (spec 1.165 §7.5): on a page that is shown on a website only these
       * types are selectable, the others are shown disabled; undefined = all types.
       */
      async add(readOnly = true, allowedTypes?: string[], pageKey?: string): Promise<string | undefined> {
        if (readOnly) return;
        // dynamic: a static import here puts the editor on the dashboard (see section-editor.loader.ts)
        const { CardSelectModal } = await import('./card-select.modal');
        const modal = await store.modalController.create({
          component: CardSelectModal,
          cssClass: 'modal-fullscreen',
          componentProps: { 
            category: store.sectionTypes(),
            slug: 'section',
            disabledNames: allowedTypes ? store.sectionTypes().items.map(i => i.name).filter(n => !allowedTypes.includes(n)) : [],
          }
        });
        modal.present();
        const { data, role } = await modal.onWillDismiss();
        if (role === 'confirm' && data) { // data = selected CategoryItemModel
          const item = data as CategoryItemModel;
          const section = withPageGroup(createPickedSection(item.name, store.tenantId()), pageKey, (key) => !!store.appStore.getGroup(key));
          const sectionId = await this.edit(section, readOnly);
          this.reload();
          return sectionId;
        }
      },

      /** The section types a page on a website may get (allowedSectionTypesForPage); undefined = no website shows it. */
      async allowedTypesForPage(pageKey: string | undefined): Promise<string[] | undefined> {
        if (!pageKey) return undefined;
        const sites = await firstValueFrom(store.appStore.firestoreService.searchData<WebsiteModel>(
          WebsiteCollection, getSystemQuery(store.tenantId()), 'name', 'asc'));
        return allowedSectionTypesForPage(pageKey, sites ?? []);
      },

      /**
       * The warning for a section that other pages show too (spec 1.203 §5.7); '' for none. A new section has no key yet;
       * a failed query is reported and gives no note — it never blocks opening the editor.
       */
      async linkedNoteFor(section: SectionModel, readOnly: boolean, fromPageKey: string | undefined): Promise<string> {
        if (readOnly || !section.okey) return '';
        try {
          const tenantId = store.tenantId();
          // one array clause only (Firestore allows no second one next to `tenants`, and no index): linkedPageNames keeps this tenant's live pages
          const pages = await store.appStore.firestoreService.getDataOnceStrict<PageModel>(
            PageCollection, [{ key: 'sections', operator: 'array-contains-any', value: sectionKeyForms(section.okey, tenantId) }]);
          return linkedNoteText(linkedPageNames(pages, fromPageKey, tenantId), store.i18n.linked_note_text(), store.i18n.linked_note_more());
        } catch (error) {
          store.errorHandler.handleError(error);
          return '';
        }
      },

      async edit(section?: SectionModel, readOnly = true, fromPageKey?: string): Promise<string | undefined> {
        if (!section || opening) return;
        const original = section;
        const roles = this.getRoles();
        const states = store.appStore.getCategory('content_state');
        opening = true;
        let modal: HTMLIonModalElement | undefined;
        let editor: OpenedArticleEditor | undefined;
        try {
          if (section.type === 'article' && !readOnly) await store.articleBlocksGate.load();
          if (section.type === 'people' && !readOnly) await store.peopleEditorGate.load();
          if (section.type === 'timeline' && !readOnly) await store.timelineEditorGate.load();
          const linkedNote = await this.linkedNoteFor(section, readOnly, fromPageKey);
          // the article editor saves by itself (spec 1.175 §7.1)
          if (usesArticleEditor(section, readOnly, store.articleBlocksGate.open())) {
            const isNew = !section.okey;
            const article = isNew ? newArticleFrom(section, store.tenantId(), generateRandomString(20)) : section as ArticleSection;
            const host = { modalController: store.modalController, toastController: store.toastController, errorHandler: store.errorHandler, openFailed: store.i18n.article_openFailed };
            editor = await openArticleEditor(host, article, { isNew, currentUser: store.currentUser(), roles, states, tagModel: 'section', linkedNote });
          } else if (usesPeopleEditor(section, readOnly, store.peopleEditorGate.open())) {
            // like a new article, a new people section gets its key now (spec 1.181 §7.1)
            const isNew = !section.okey;
            const people = (isNew ? { ...section, okey: generateRandomString(20) } : section) as PeopleSection;
            const host = { modalController: store.modalController, toastController: store.toastController, errorHandler: store.errorHandler, openFailed: store.i18n.article_openFailed };
            editor = await openPeopleEditor(host, people, { isNew, currentUser: store.currentUser(), roles, states, tagModel: 'section', linkedNote });
          } else if (usesTimelineEditor(section, readOnly, store.timelineEditorGate.open())) {
            // like a new people section, a new Zeitstrahl gets its key now (spec 1.211 §7.1)
            const isNew = !section.okey;
            const timeline = (isNew ? { ...section, okey: generateRandomString(20) } : section) as TimelineSection;
            const host = { modalController: store.modalController, toastController: store.toastController, errorHandler: store.errorHandler, openFailed: store.i18n.article_openFailed };
            editor = await openTimelineEditor(host, timeline, { isNew, currentUser: store.currentUser(), roles, states, tagModel: 'section', linkedNote });
          } else {
            const { SectionEditModal } = await import('./section-edit.modal');
            modal = await store.modalController.create({
              component: SectionEditModal,
              cssClass: 'modal-fullscreen',
              componentProps: {
                section,
                currentUser: store.currentUser(),
                tagModel: 'section',
                roles,
                states,
                readOnly,
                linkedNote
              }
            });
            modal.present();
          }
        } finally {
          opening = false;
        }
        if (!modal) {
          const sectionId = await editor?.closed;
          if (sectionId) this.reload();
          return sectionId;
        }
        const { data, role } = await modal.onWillDismiss();
        if (role === 'confirm' && data && !readOnly) {
          const section = narrowSection(data);
          if (section) {
            store.clearError();
            try {
              // a saved list that moves to another group loses its entries: they belong to the old group's members.
              // Confirmed first, but deleted only after the section is saved (see below).
              let clearGroupKey: string | undefined;
              if (section.okey?.length > 0 && section.type === 'list' && original.type === 'list') {
                const oldGroupKey = (original as ListSection).properties?.groupKey ?? '';
                if (((section as ListSection).properties?.groupKey ?? '') !== oldGroupKey) {
                  const go = await confirm(store.alertController, store.i18n.list_config_changeGroup(), store.i18n.ok(), store.i18n.cancel(), true);
                  if (go !== true) return;
                  clearGroupKey = oldGroupKey;
                }
              }
              const sectionId = section.okey?.length === 0 ?
                await store.sectionService.create(section, store.currentUser()) :
                await store.sectionService.update(data, store.currentUser());
              if (clearGroupKey !== undefined) {
                // orphaned old-group entries are invisible to the new group and harmless; a failure here must not undo the save
                try {
                  await store.listItemService.removeAll(section.okey, clearGroupKey, store.tenantId());
                } catch (error) {
                  store.errorHandler.handleError(error);
                  store.setError(store.i18n.list_config_clearFailed());
                }
              }
              this.reload();
              return sectionId;
            } catch (error) {
              store.setError(store.i18n.error_save());
              throw error;
            }
          }
        }
      },

      async delete(section?: SectionModel, readOnly = true): Promise<void> {
        if (readOnly || !section) return;
        const result = await confirm(store.alertController, store.i18n.delete_confirm(), store.i18n.ok(), store.i18n.cancel(), true);
        if (result === true) {
          store.clearError();
          try {
            // a list's entries go first: if that fails the section stays, so the user can retry and no orphaned list remains
            if (section.type === 'list') {
              await store.listItemService.removeAll(section.okey, (section as ListSection).properties?.groupKey ?? '', store.tenantId());
            }
            await store.sectionService.delete(section, store.currentUser());
            this.reset();
          } catch (error) {
            store.setError(store.i18n.error_delete());
            throw error;
          }
        }
      },

      async save(section: SectionModel): Promise<void> {
        store.clearError();
        try {
          await store.sectionService.update(section, store.currentUser());
          this.reload();
        } catch (error) {
          store.setError(store.i18n.error_save());
          throw error;
        }
      },

      async uploadImage(section?: ArticleSection): Promise<void> {
        if (!section) return;
        // an article with blocks (spec 1.173) has its images in the blocks: never write the old `images`
        if (articleBlocksOf(section)) {
          await showToast(store.toastController, fill(store.i18n.article_not_linked(), { name: section.name || section.title || section.okey }));
          return;
        }
        // 1) pick an image file; the source sheet may also return a reference (album, avatar, icon) that needs no upload
        let file: File | undefined;
        if (store.filePicker) {
          const result = await store.filePicker.pick({ preset: 'image', multiple: false });
          if (result.kind === 'images') {
            const picked = result.images[0];
            if (!picked) return;
            section.properties.images = [...(section.properties.images ?? []), picked];
            // a reference has no file to download: a download action left by an earlier upload falls back to the default
            if (section.properties.imageStyle?.action === ImageActionType.Download) {
              section.properties.imageStyle = { ...section.properties.imageStyle, action: ImageActionType.OpenSlider };
            }
            store.clearError();
            try {
              await store.sectionService.update(section, store.currentUser());
              this.reload();
            } catch (error) {
              store.setError(store.i18n.error_save());
              throw error;
            }
            return;
          }
          file = result.kind === 'files' ? result.files[0] : undefined;
        } else {
          file = await store.uploadService.pickFile(IMAGE_MIMETYPES);
        }
        if (!file) return;

        // 2) upload the image file into Firestorage
        const storagePath = `tenant/${store.tenantId()}/section/${section.okey}/image/${sanitizeFileName(file.name)}`;
        const downloadUrl = await store.uploadService.uploadFile(file, storagePath, 'Upload Section Image');
        if (!downloadUrl) return;

        // 3) update the section with the new image URL
        const imgixBaseUrl = store.appStore.env.services.imgixBaseUrl; // https://bkaiser.imgix.net
        const newImage = {
          ...IMAGE_CONFIG_SHAPE,
          url: `${imgixBaseUrl}/${storagePath}`,
          actionUrl: downloadUrl,
          altText: file.name,
          label: file.name.replace(/\.[^.]+$/, ''),
        };
        if (!section.properties.images) {
          section.properties.images = [];
        }
        section.properties.images = [...section.properties.images, newImage];
        // a new object: the stored style may be absent (spec 1.171 D1b) and IMAGE_STYLE_SHAPE must never be mutated
        section.properties.imageStyle = { ...section.properties.imageStyle, action: ImageActionType.Download };
        store.clearError();
        try {
          await store.sectionService.update(section, store.currentUser());
          await this.createDocument(file, storagePath, downloadUrl);  // create a document for the uploaded image
          this.reload();
        } catch (error) {
          store.setError(store.i18n.error_save());
          throw error;
        }
      },

      /**
       * Picks a file and uploads it as the file of a button (and records it as a document). Returns its address and name, for the
       * button editor to write into the form; the button itself is not saved here. undefined: nothing picked, or the upload failed.
       */
      async uploadButtonFile(sectionKey: string | undefined): Promise<{ url: string; name: string } | undefined> {
        const file = await store.uploadService.pickFile(DEFAULT_MIMETYPES);
        if (!file) return undefined;
        // a new button has no key until it is saved: its file gets a folder of its own
        const folder = sectionKey || `new-${Date.now()}`;
        const storagePath = `tenant/${store.tenantId()}/section/${folder}/file/${sanitizeFileName(file.name)}`;
        const downloadUrl = await store.uploadService.uploadFile(file, storagePath, 'Upload Section File');
        if (!downloadUrl) return undefined;
        await this.createDocument(file, storagePath, downloadUrl);
        return { url: downloadUrl, name: file.name };
      },

      async uploadFile(section?: ButtonSection): Promise<void> {
        if (!section) return;
        // 1) pick a file
        const file = await store.uploadService.pickFile(DEFAULT_MIMETYPES);
        if (!file) return;

        // 2) upload the file into Firestorage
        const storagePath = `tenant/${store.tenantId()}/section/${section.okey}/file/${sanitizeFileName(file.name)}`;
        const downloadUrl = await store.uploadService.uploadFile(file, storagePath, 'Upload Section File');
        if (!downloadUrl) return;

        // 3) update the section with the new file URL
        // legacy button sections were stored without an action object; Firestore reads do not
        // apply the model defaults, so seed it before writing into it (see BUTTON_CONFIG_SHAPE).
        if (!section.properties.action) {
          section.properties.action = { type: ButtonAction.Download, url: '', altText: '' };
        }
        section.properties.action.url = downloadUrl;
        section.properties.action.altText = file.name;
        section.properties.action.type = ButtonAction.Download;
        store.clearError();
        try {
          await store.sectionService.update(section, store.currentUser());
          await this.createDocument(file, storagePath, downloadUrl);  // create a document for the uploaded file
          this.reload();
        } catch (error) {
          store.setError(store.i18n.error_save());
          throw error;
        }
      },

      async createDocument(file: File, storagePath: string, downloadUrl: string) {
        return store.uploadService.createAndSaveDocument(file, store.tenantId(), storagePath, downloadUrl, store.currentUser());
      },

      /**
       * Export the currently-filtered sections. `type === 'csv'` downloads a CSV
       * (okey, name, type, state, tags); any other value downloads pretty JSON.
       */
      async export(type: string): Promise<void> {
        const sections = store.filteredSections() ?? [];
        if (type === 'csv') {
          const rows = [
            ['okey', 'name', 'type', 'state', 'tags'],
            ...sections.map(s => [s.okey ?? '', s.name ?? '', s.type ?? '', s.state ?? '', s.tags ?? ''])
          ];
          await exportCsv(rows, getExportFileName('sections', 'csv'), undefined, { feature: 'cms', pii: true });
        } else {
          await downloadTextFile(JSON.stringify(sections, null, 2), getExportFileName('sections', 'json'), { feature: 'cms', pii: true });
        }
      },

      /**
       * «Versenden» of a news article: first the recipients are picked (persons, with group filter and select-all), then the usual Versand
       * (spec 1.145) opens with them, its subject the article's title and its mail the article's blocks, as «Artikel einfügen» would put them
       * in (spec 1.176 §8.3). Nothing happens if the picker is closed or nobody is checked.
       */
      async send(section: SectionModel): Promise<void> {
        if (section.type !== 'article') return;
        const currentUser = store.appStore.currentUser();
        if (!currentUser) return;
        const picker = await store.modalController.create({
          component: await loadPersonSelectModal(),
          componentProps: { selectedTag: '', currentUser, multiple: true },
          cssClass: 'modal-fixed-height',
        });
        await picker.present();
        const { data, role } = await picker.onWillDismiss<PersonSelectResult>();
        if (role !== 'confirm' || data?.kind !== 'multi' || data.persons.length === 0) return;

        // the Versand lib is loaded only when a Versand starts: it carries the composer and its editor
        const { openBulkEmailFlow, toVersandRecipients } = await import('@okr/content-pdf-template-feature');
        await store.appStore.loadDirectory(data.persons.map(p => `person.${p.okey}`));
        const recipients = toVersandRecipients(data.persons, (p) => store.appStore.getDirectoryEntry(`person.${p.okey}`)?.favEmail);
        // a mail is a snapshot: avatar:/icon: references become the picture they show now (spec 1.200)
        // (an avatar not cached yet is read first, so the mail does not get the default icon)
        const blocks = await resolveMailImageRefsAwaited(
          mailBlocksFromArticle(section as ArticleSection, (html) => store.appStore.replacePlaceholders(html), () => crypto.randomUUID()),
          (url) => lookupImageUrl(store.imageRefResolver, url));
        await openBulkEmailFlow({
          modalController: store.modalController,
          firestoreService: store.firestoreService,
          appStore: store.appStore,
          tenantId: store.tenantId(),
        }, recipients, undefined, undefined, undefined, { subject: section.title ?? '', blocks });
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

      /**
       * Alarm the Notfall group, with the caller's coordinates when they can be had.
       *
       * Resolved through `requestGroupRoomAccess`, never by room name: the Notfall group runs
       * in `chatMode: 'ask'`, so a name lookup returns the SHARED group room — which a
       * non-member has not joined and cannot post into. Since a non-member is exactly who
       * presses this button, the name lookup made the alarm fail for its whole audience.
       * The callable hands back that person's own room with the group and joins them into it.
       *
       * Every exit reports: an emergency button that fails silently is worse than one that
       * is not there, because the caller walks away believing help is coming.
       */
      async sendEmergencyMessage(): Promise<void> {
        const currentUser = store.currentUser();
        if (!currentUser) return;
        // 1.107: say plainly that the chat is down instead of failing silently or pretending it was sent
        if (this.isChatBlocked()) {
          await this.showChatBlockedNotice();
          return;
        }
        try {
          // Initialise on demand rather than bailing out — the button is reachable from a
          // content page the user may have opened without ever touching the chat.
          const chat = await store.chatService();
          await chat.ensureInitialized();
          const { roomId } = await chat.requestGroupRoomAccess(EMERGENCY_GROUP_KEY);
          const name = currentUser.firstName + ' ' + currentUser.lastName;
          // Own number, read from the address-directory projection rather than the `addresses`
          // vault: the projection is the registered-visible path, so this needs no vault read at
          // all. At most 3 seconds: a slow read must not hold back the alarm. Sending it is the
          // caller's own disclosure — pressing the button is the consent, and the section text
          // announces it.
          // It goes out as a tel: link, and the name as a chip that opens the person.
          const ownKey = `person.${currentUser.personKey}`;
          await Promise.race([store.appStore.loadDirectory([ownKey]), new Promise(resolve => setTimeout(resolve, 3000))]);
          const phone = store.appStore.getDirectoryEntry(ownKey)?.favPhone ?? '';
          // Asked for after the room is settled: the OS location prompt can sit there for a
          // while, and a denied or slow fix must still produce an alarm.
          const position = await this.getCurrentPosition();
          const text = position ? store.i18n.emergency_needs_help() : store.i18n.emergency_needs_help_unknown_location();
          await chat.sendEmergencyAlarm(roomId, { name, text, phone, phoneLabel: store.i18n.emergency_phone() }, position);
          await showToast(store.toastController, store.i18n.emergency_sent());
        } catch (error) {
          if (isChatBlockedError(error, this.isChatBlocked())) {
            await this.showChatBlockedNotice();
            return;
          }
          console.error('SectionStore.sendEmergencyMessage: Failed to send:', error);
          await showToast(store.toastController, store.i18n.emergency_error());
        }
      },

      /** 1.107: true while the chat is blocked for the current person (read live, not captured). */
      isChatBlocked(): boolean {
        return store.chatStatus.isEffectivelyBlocked(store.currentUser()?.personKey);
      },

      /** 1.107: the admin's maintenance message (or the default) instead of an error toast. */
      async showChatBlockedNotice(): Promise<void> {
        await notify(
          store.alertController,
          store.i18n.chat_blocked_title(),
          chatBlockedAlertMessage(store.chatStatus.message(), store.i18n.chat_blocked_default()),
          store.i18n.ok(),
        );
      },

      /**
       * The caller's current position for the emergency alarm, or `undefined` when there is none.
       *
       * NEVER throws: a denied permission, a missing Geolocation API or a fix that does not arrive
       * within the timeout must still let `sendEmergencyMessage` raise the alarm — then without a
       * location. Before, every one of these rejected and the alarm ended in an error toast.
       * A fix up to a minute old is accepted, so a phone that just had one answers at once.
       */
      async getCurrentPosition(): Promise<Coordinates | undefined> {
        const options = { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 };
        try {
          if (Capacitor.isNativePlatform()) {
            const permissionStatus = await Geolocation.requestPermissions();
            if (permissionStatus.location !== 'granted') {
              console.warn('SectionStore.getCurrentPosition: location permission denied, alarm goes out without a location');
              return undefined;
            }
            const pos: Position = await Geolocation.getCurrentPosition(options);
            return { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
          }
          if (!navigator.geolocation) {
            console.warn('SectionStore.getCurrentPosition: geolocation not supported, alarm goes out without a location');
            return undefined;
          }
          const pos = await new Promise<GeolocationPosition>((resolve, reject) => {
            navigator.geolocation.getCurrentPosition(resolve, reject, options);
          });
          debugMessage('SectionStore.getCurrentPosition: position received.', store.currentUser());
          return { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
        } catch (error) {
          console.warn('SectionStore.getCurrentPosition: no position, alarm goes out without a location:', error);
          return undefined;
        }
      },
    }
  })
);


@Injectable({
  providedIn: 'root'
})
export class SectionStore extends _SectionStore {
  constructor() {
    super();
  }
}