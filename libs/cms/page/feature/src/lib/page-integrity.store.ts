import { computed, ErrorHandler, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { AlertController, ModalController, ToastController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { Observable, firstValueFrom, forkJoin, from, of } from 'rxjs';
import { Router } from '@angular/router';
import type { StorageReference } from 'firebase/storage';

import { STORAGE } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { AppStore } from '@okr/shared-feature';
import { AccordionSection, ArticleSection, OkrModel, DocumentCollection, DocumentModel, ImageConfig, ImageType, LogInfo, MembershipCollection, MembershipModel, MenuItemModel, OrgCollection, OrgModel, PageCollection, PageModel, PeopleSection, PersonCollection, TimelineSection, PersonModel, SectionModel, UserModel, articleBlocksOf } from '@okr/shared-models';
import { confirm, downloadToBrowser, navigateByUrl, showToast } from '@okr/shared-util-angular';
import { DateFormat, convertDateFormatToString, fill, generateRandomString, getFullName, getSystemQuery, getTodayStr, replaceSubstring, safeStructuredClone } from '@okr/shared-util-core';
import { I18nService } from '@okr/shared-i18n';
import { ImageDetailModal } from '@okr/shared-ui';

import { DocumentService } from '@okr/content-document-data-access';
import { extractDateFromFileName, extractTagsFromStoragePath, extractTitleFromFileName, getDocumentIndex } from '@okr/content-document-util';
import { MenuService } from '@okr/cms-menu-data-access';
import { MenuModal } from '@okr/cms-menu-feature';
import { PageService } from '@okr/cms-page-data-access';
import { ArticleBlocksGate, PeopleEditorGate, SectionService, TimelineEditorGate } from '@okr/cms-section-data-access';
import { loadSectionEditModal, openArticleEditor, openPeopleEditor, openTimelineEditor, type ArticleEditorHost, type OpenedArticleEditor } from '@okr/cms-section-feature';
import { SECTION_I18N_KEYS, isImageLinked, newArticleFrom, usesArticleEditor, usesPeopleEditor, usesTimelineEditor } from '@okr/cms-section-util';

import { PAGE_I18N_KEYS } from '@okr/cms-page-util';

export type MissingMenuRef = {
  parent: MenuItemModel;   // menu item that contains the broken reference
  missingKey: string;      // the child name that does not exist
};

export type MissingSectionRef = {
  page: PageModel;         // page that references the missing section
  rawKey: string;          // as stored in page.sections (may contain @TID@)
  resolvedKey: string;     // fully resolved okey
};

/** A section image file that exists in Firebase Storage but has no docs DB entry. */
export type SectionImageRef = {
  section: SectionModel;   // the section the image was uploaded for
  fullPath: string;        // storage path, e.g. tenant/<tid>/section/<key>/file.jpg
  downloadUrl: string;
  size: number;
  contentType: string;
  timeCreated: string;     // ISO 8601 from storage metadata
  updated: string;         // ISO 8601 from storage metadata
  md5Hash: string;         // base64-encoded MD5 from storage metadata
};

export type PageIntegrityState = {
  modelType: string | undefined;
  log: LogInfo[];
  logTitle: string;
  orphanedSections: SectionModel[];
  orphanedMenus: MenuItemModel[];
  missingMenuRefs: MissingMenuRef[];
  missingSectionRefs: MissingSectionRef[];
  sectionImagesMissingDoc: SectionImageRef[];
};

export const initialState: PageIntegrityState = {
  modelType: undefined,
  log: [],
  logTitle: '',
  orphanedSections: [],
  orphanedMenus: [],
  missingMenuRefs: [],
  missingSectionRefs: [],
  sectionImagesMissingDoc: [],
};

/** List all (non-recursive) file refs directly under a storage directory; [] if the dir does not exist. */
async function listStorageImages(storage: import('firebase/storage').FirebaseStorage, dir: string): Promise<StorageReference[]> {
  try {
    const { listAll, ref } = await import('firebase/storage');
    return (await listAll(ref(storage, dir))).items;
  } catch {
    return [];
  }
}

/** Convert an ISO 8601 date string from Firebase Storage metadata to the app's store date format. */
function isoToStoreDate(iso: string): string {
  return convertDateFormatToString(iso.substring(0, 10), DateFormat.IsoDate, DateFormat.StoreDate);
}

export const PageIntegrityStore = signalStore(
  withState(initialState),
  withProps(() => ({
    appStore: inject(AppStore),
    router: inject(Router),
    storage: inject(STORAGE),
    firestoreService: inject(FirestoreService),
    sectionService: inject(SectionService),
    articleBlocksGate: inject(ArticleBlocksGate),
    peopleEditorGate: inject(PeopleEditorGate),
    timelineEditorGate: inject(TimelineEditorGate),
    documentService: inject(DocumentService),
    menuService: inject(MenuService),
    pageService: inject(PageService),
    modalController: inject(ModalController),
    alertController: inject(AlertController),
    toastController: inject(ToastController),
    errorHandler: inject(ErrorHandler),
    i18nService: inject(I18nService)
  })),
  withProps(store => ({
    i18n: store.i18nService.translateAll(PAGE_I18N_KEYS),
    sectionI18n: store.i18nService.translateAll({ article_not_linked: SECTION_I18N_KEYS.article_not_linked, article_openFailed: SECTION_I18N_KEYS.article_openFailed }),

    dataResource: rxResource({
      params: () => ({
        modelType: store.modelType(),
      }),
      stream: ({ params }): Observable<OkrModel[] | undefined> => {
        switch (params.modelType) {
          case 'person':
            return store.firestoreService.searchData<PersonModel>(PersonCollection, getSystemQuery(store.appStore.env.tenantId), 'lastName', 'asc');
          case 'org':
            return store.firestoreService.searchData<OrgModel>(OrgCollection, getSystemQuery(store.appStore.env.tenantId), 'name', 'asc');
          case 'membership':
            return store.firestoreService.searchData<MembershipModel>(MembershipCollection, getSystemQuery(store.appStore.env.tenantId), 'memberName2', 'asc');
          default:
            return of(undefined);
        }
      },
    }),
  })),

  withComputed(state => {
    return {
      currentUser: computed(() => state.appStore.currentUser()),
      isLoading: computed(() => state.dataResource.isLoading()),
      data: computed(() => state.dataResource.value() ?? []),
    };
  }),

  withMethods(store => {
    /** a section is being opened: a second press meanwhile is ignored */
    let opening = false;
    const articleEditorHost: ArticleEditorHost = {
      modalController: store.modalController, toastController: store.toastController, errorHandler: store.errorHandler, openFailed: store.sectionI18n.article_openFailed,
    };
    return {
      /******************************** setters (filter) ******************************************* */
      setModelType(modelType: string | undefined): void {
        patchState(store, { modelType, log: [], logTitle: '' });
      },

      /******************************** setters (filter) ******************************************* */
      findOrphanedSections(): void {
        const tenantId = store.appStore.env.tenantId;

        const sections$ = from(store.sectionService.listOnce());
        const pages$ = from(store.firestoreService
          .getDataOnce<PageModel>(PageCollection, getSystemQuery(tenantId), 'name', 'asc'));

        forkJoin([sections$, pages$]).subscribe(([sections, pages]) => {
          // Collect every section key referenced by at least one page
          const referencedKeys = new Set<string>();
          for (const page of pages) {
            for (const key of (page.sections ?? [])) {
              const id = replaceSubstring(key, '@TID@', tenantId);
              referencedKeys.add(id);
            }
          }

          // Also collect sectionIds from AccordionConfig items and AvatarConfig.linkedSection
          for (const section of sections) {
            if (section.type === 'accordion') {
              const acc = section as AccordionSection;
              if (acc.properties.items) {
                for (const item of acc.properties.items) {
                  if (item.key) {
                    const id = replaceSubstring(item.key, '@TID@', tenantId);
                    referencedKeys.add(id);
                  }
                } 
              }
            }

            // PeopleConfig: properties.avatar.linkedSection
            if (section.type === 'people') {
              const ps = section as PeopleSection;
              const key = ps.properties.avatar.linkedSection
              if (key) {
                const id = replaceSubstring(key, '@TID@', tenantId);
                referencedKeys.add(id);
              }
            }
          }
          const orphaned = sections.filter(s => s.okey && !referencedKeys.has(s.okey));
          patchState(store, { orphanedSections: orphaned });
        });
      },

      async editSection(section: SectionModel): Promise<void> {
        if (opening) return;
        const currentUser: UserModel | undefined = store.currentUser();
        const roles = store.appStore.getCategory('roles');
        const states = store.appStore.getCategory('content_state');
        opening = true;
        let modal: HTMLIonModalElement | undefined;
        let editor: OpenedArticleEditor | undefined;
        try {
          if (section.type === 'article') await store.articleBlocksGate.load();
          if (section.type === 'people') await store.peopleEditorGate.load();
          if (section.type === 'timeline') await store.timelineEditorGate.load();
          // the article editor saves by itself (spec 1.175 §7.1)
          if (usesArticleEditor(section, false, store.articleBlocksGate.open())) {
            const options = { isNew: false, currentUser, roles, states, tagModel: 'section_default' };
            editor = await openArticleEditor(articleEditorHost, section as ArticleSection, options);
          } else if (usesPeopleEditor(section, false, store.peopleEditorGate.open())) {
            const options = { isNew: false, currentUser, roles, states, tagModel: 'section_default' };
            editor = await openPeopleEditor(articleEditorHost, section as PeopleSection, options);
          } else if (usesTimelineEditor(section, false, store.timelineEditorGate.open())) {
            const options = { isNew: false, currentUser, roles, states, tagModel: 'section_default' };
            editor = await openTimelineEditor(articleEditorHost, section as TimelineSection, options);
          } else {
            modal = await store.modalController.create({
              component: await loadSectionEditModal(),
              cssClass: 'modal-fullscreen',
              componentProps: {
                section,
                currentUser,
                tagModel: 'section_default',
                roles,
                states,
                readOnly: false
              },
            });
            await modal.present();
          }
        } finally {
          opening = false;
        }
        if (!modal) {
          if (await editor?.closed) this.findOrphanedSections();
          return;
        }
        const { data, role } = await modal.onWillDismiss();
        if (role === 'confirm' && data) {
          await store.sectionService.update(data as SectionModel, currentUser);
          // Refresh orphaned list
          this.findOrphanedSections();
        }
      },

      async removeSection(section: SectionModel): Promise<void> {
        const ok = await confirm(store.alertController, store.i18n.content_section_delete_confirm(), store.i18n.ok(), store.i18n.cancel(), true);
        if (ok) {
          await store.sectionService.delete(section, store.currentUser());
          patchState(store, {
            orphanedSections: store.orphanedSections().filter(s => s.okey !== section.okey),
          });
        }
      },

      findMissingSections(): void {
        const tenantId = store.appStore.env.tenantId;
        const sections$ = from(store.sectionService.listOnce());
        const pages$ = from(store.firestoreService
          .getDataOnce<PageModel>(PageCollection, getSystemQuery(tenantId), 'name', 'asc'));

        forkJoin([sections$, pages$]).subscribe(([sections, pages]) => {
          const existingKeys = new Set(sections.map(s => s.okey).filter(Boolean));
          const refs: MissingSectionRef[] = [];
          for (const page of pages) {
            for (const rawKey of (page.sections ?? [])) {
              const resolvedKey = replaceSubstring(rawKey, '@TID@', tenantId);
              if (!existingKeys.has(resolvedKey)) {
                refs.push({ page, rawKey, resolvedKey });
              }
            }
          }
          patchState(store, { missingSectionRefs: refs });
        });
      },

      findOrphanedMenus(): void {
        from(store.menuService.listOnce()).subscribe(menuItems => {
          // Collect every menu item key referenced as a sub-item by any parent
          const referencedKeys = new Set<string>();
          for (const item of menuItems) {
            switch(item.action) {
              case 'main':
              case 'context':
                referencedKeys.add(item.name);
                // falls through — a main/context menu contributes its own name AND its children
              case 'sub': 
                for (const key of (item.menuItems ?? [])) {
                  referencedKeys.add(key);
                }
            }
          }
          const orphaned = menuItems.filter(m => m.name && !referencedKeys.has(m.name));
          patchState(store, { orphanedMenus: orphaned });
        });
      },

      async editMenu(menuItem: MenuItemModel): Promise<void> {
        const _menuItem = safeStructuredClone(menuItem);
        const modal = await store.modalController.create({
          component: MenuModal,
          componentProps: {
            menuItem: _menuItem,
            currentUser: store.currentUser(),
            tagModel: 'menuitem',
            roles: store.appStore.getCategory('roles'),
            types: store.appStore.getCategory('menu_action'),
            readOnly: false,
          },
        });
        await modal.present();
        const { data, role } = await modal.onWillDismiss();
        if (role === 'confirm' && data) {
          await store.menuService.update(data as MenuItemModel, store.currentUser());
          this.findOrphanedMenus();
        }
      },

      async removeMenu(menuItem: MenuItemModel): Promise<void> {
        const ok = await confirm(store.alertController, store.i18n.content_menu_delete_confirm(), store.i18n.ok(), store.i18n.cancel(), true);
        if (ok) {
          await store.menuService.delete(menuItem, store.currentUser());
          patchState(store, {
            orphanedMenus: store.orphanedMenus().filter(m => m.okey !== menuItem.okey),
          });
        }
      },

      findMissingMenus(): void {
        from(store.menuService.listOnce()).subscribe(menuItems => {
          const existingNames = new Set(menuItems.map(m => m.name).filter(Boolean));
          const refs: MissingMenuRef[] = [];
          for (const item of menuItems) {
            for (const childKey of (item.menuItems ?? [])) {
              if (!existingNames.has(childKey)) {
                refs.push({ parent: item, missingKey: childKey });
              }
            }
          }
          patchState(store, { missingMenuRefs: refs });
        });
      },

      async addMissingMenu(ref: MissingMenuRef): Promise<void> {
        const newItem = { name: ref.missingKey, action: 'sub', menuItems: [], tenants: [store.appStore.env.tenantId] } as unknown as MenuItemModel;
        await store.menuService.create(newItem, store.currentUser());
        this.findMissingMenus();
      },

      async removeMissingMenuRef(ref: MissingMenuRef): Promise<void> {
        const ok = await confirm(store.alertController, store.i18n.content_menu_delete_confirm(), store.i18n.ok(), store.i18n.cancel(), true);
        if (!ok) return;
        const updated = { ...ref.parent, menuItems: (ref.parent.menuItems ?? []).filter(k => k !== ref.missingKey) };
        await store.menuService.update(updated as MenuItemModel, store.currentUser());
        patchState(store, { missingMenuRefs: store.missingMenuRefs().filter(r => !(r.parent.okey === ref.parent.okey && r.missingKey === ref.missingKey)) });
      },

      async createMissingSection(ref: MissingSectionRef): Promise<void> {
        if (opening) return;
        const currentUser = store.currentUser();
        const roles = store.appStore.getCategory('roles');
        const states = store.appStore.getCategory('content_state');
        const newSection = { okey: '', type: 'article', state: 'active', name: ref.resolvedKey, title: '', tenants: [store.appStore.env.tenantId] } as unknown as SectionModel;
        opening = true;
        let modal: HTMLIonModalElement | undefined;
        let editor: OpenedArticleEditor | undefined;
        try {
          await store.articleBlocksGate.load();
          if (usesArticleEditor(newSection, false, store.articleBlocksGate.open())) {
            const article = newArticleFrom(newSection, store.appStore.env.tenantId, generateRandomString(20));
            editor = await openArticleEditor(articleEditorHost, article, { isNew: true, currentUser, roles, states, tagModel: 'section_default' });
          } else {
            modal = await store.modalController.create({
              component: await loadSectionEditModal(),
              cssClass: 'modal-fullscreen',
              componentProps: { section: newSection, currentUser, tagModel: 'section_default', roles, states, readOnly: false, isNew: true },
            });
            await modal.present();
          }
        } finally {
          opening = false;
        }
        if (!modal) {
          const savedKey = await editor?.closed;
          if (savedKey) {
            await this.replaceSectionKey(ref, savedKey);
            this.findMissingSections();
          }
          return;
        }
        const { data, role } = await modal.onWillDismiss();
        if (role !== 'confirm' || !data) return;
        const newKey = await store.sectionService.create(data as SectionModel, currentUser);
        if (newKey) await this.replaceSectionKey(ref, newKey);
        this.findMissingSections();
      },

      /** Update the page: replace the broken raw key with the newly created section key */
      async replaceSectionKey(ref: MissingSectionRef, newKey: string): Promise<void> {
        const updatedSections = (ref.page.sections ?? []).map(k => k === ref.rawKey ? newKey : k);
        await store.pageService.update({ ...ref.page, sections: updatedSections }, store.currentUser());
      },

      async removeSectionRefFromPage(ref: MissingSectionRef): Promise<void> {
        const ok = await confirm(store.alertController, store.i18n.content_section_delete_confirm(), store.i18n.ok(), store.i18n.cancel(), true);
        if (!ok) return;
        const updatedSections = (ref.page.sections ?? []).filter(k => k !== ref.rawKey);
        await store.pageService.update({ ...ref.page, sections: updatedSections }, store.currentUser());
        patchState(store, { missingSectionRefs: store.missingSectionRefs().filter(r => !(r.page.okey === ref.page.okey && r.rawKey === ref.rawKey)) });
      },

      clearOrphanedSections(): void {
        patchState(store, { orphanedSections: [] });
      },

      clearOrphanedMenus(): void {
        patchState(store, { orphanedMenus: [] });
      },

      clearMissingSections(): void {
        patchState(store, { missingSectionRefs: [] });
      },

      clearMissingMenus(): void {
        patchState(store, { missingMenuRefs: [] });
      },

      async editPage(page: PageModel): Promise<void> {
        await navigateByUrl(store.router, `/private/${page.okey}/c-contentpage`, { readOnly: false });
      },

      /******************************** section images without a docs entry ******************************************* */
      // For each section, list its uploaded images in storage (tenant/<tid>/section/<key>)
      // and report those for which no docs Firestore entry exists.
      async findSectionImagesWithMissingDoc(): Promise<void> {
        const { getDownloadURL, getMetadata } = await import('firebase/storage');
        const storage = await store.storage();
        const tenantId = store.appStore.env.tenantId;
        const [allDocs, sections] = await Promise.all([
          store.documentService.listOnce(),
          store.sectionService.listOnce(),
        ]);
        const existingPaths = new Set(allDocs.map(d => d.fullPath).filter(Boolean));

        const refs: SectionImageRef[] = [];
        await Promise.all(sections.map(async (section) => {
          if (!section.okey) return;
          const dir = `tenant/${tenantId}/section/${section.okey}`;
          const items = await listStorageImages(storage, dir);
          await Promise.all(items
            .filter(item => !existingPaths.has(item.fullPath))
            .map(async (item) => {
              try {
                const [metadata, downloadUrl] = await Promise.all([getMetadata(item), getDownloadURL(item)]);
                if (!(metadata.contentType ?? '').startsWith('image/')) return; // images only
                refs.push({
                  section,
                  fullPath: item.fullPath,
                  downloadUrl,
                  size: metadata.size,
                  contentType: metadata.contentType ?? '',
                  timeCreated: metadata.timeCreated,
                  updated: metadata.updated,
                  md5Hash: metadata.md5Hash ?? '',
                });
              } catch {
                // skip inaccessible files
              }
            }));
        }));
        patchState(store, { sectionImagesMissingDoc: refs });
      },

      clearSectionImagesMissingDoc(): void {
        patchState(store, { sectionImagesMissingDoc: [] });
      },

      async showImageDetail(image: SectionImageRef): Promise<void> {
        const modal = await store.modalController.create({
          component: ImageDetailModal,
          componentProps: {
            fullPath: image.fullPath,
            extraRows: [
              { label: 'Sektion', value: `${image.section.name} (${image.section.okey})` },
              { label: 'Typ', value: image.section.type },
            ],
          },
        });
        await modal.present();
        await modal.onWillDismiss();
      },

      async downloadImage(image: SectionImageRef): Promise<void> {
        await downloadToBrowser(store.toastController, image.downloadUrl);
      },

      async deleteImage(image: SectionImageRef): Promise<void> {
        const { deleteObject, ref } = await import('firebase/storage');
        const storage = await store.storage();
        const ok = await confirm(store.alertController, store.i18n.content_image_delete_confirm(), store.i18n.ok(), store.i18n.cancel(), true);
        if (!ok) return;
        await deleteObject(ref(storage, image.fullPath));
        patchState(store, { sectionImagesMissingDoc: store.sectionImagesMissingDoc().filter(r => r.fullPath !== image.fullPath) });
      },

      async createDocumentForImage(image: SectionImageRef): Promise<void> {
        const currentUser = store.currentUser();
        const tenantId = store.appStore.env.tenantId;

        const rawFileName = image.fullPath.split('/').pop() ?? '';
        const fileNameDate = extractDateFromFileName(rawFileName);
        const creationDate = fileNameDate ?? (image.timeCreated ? isoToStoreDate(image.timeCreated) : getTodayStr());
        const updateDate = fileNameDate ?? (image.updated ? isoToStoreDate(image.updated) : creationDate);
        const title = extractTitleFromFileName(rawFileName) || rawFileName;
        const tags = extractTagsFromStoragePath(image.fullPath);

        const document = new DocumentModel(tenantId);
        document.title = title;
        document.altText = title;
        document.fullPath = image.fullPath;
        document.url = image.downloadUrl;
        document.mimeType = image.contentType;
        document.size = image.size;
        document.source = 'storage';
        document.hash = image.md5Hash;
        document.dateOfDocCreation = creationDate;
        document.dateOfDocLastUpdate = updateDate;
        document.version = creationDate;
        document.folderKeys = [];
        document.tags = tags;
        document.authorKey = currentUser?.personKey ?? '';
        document.authorName = getFullName(currentUser?.firstName, currentUser?.lastName);
        document.index = getDocumentIndex(document);
        await store.firestoreService.createModel<DocumentModel>(
          DocumentCollection, document, store.i18n.content_image_create_conf(), store.i18n.content_image_create_error(), currentUser
        );

        // Creating the docs record alone does NOT make the image visible: the section
        // detail list and slider render section.properties.images. So also link the
        // image into its section (article/slider) unless it is already referenced.
        await this.linkImageToSection(image, title);

        patchState(store, { sectionImagesMissingDoc: store.sectionImagesMissingDoc().filter(r => r.fullPath !== image.fullPath) });
      },

      // Append an ImageConfig (pointing at the storage file) to the section's images
      // array so it shows up in the section detail list and the rendered slider.
      // Only an article exposes a properties.images list. An article with blocks (spec 1.173) is
      // never written: the image belongs into one of its blocks, which is up to the editor.
      async linkImageToSection(image: SectionImageRef, label: string): Promise<void> {
        const key = image.section.okey;
        if (!key) return;
        const fresh = await firstValueFrom(store.sectionService.read(key));
        if (!fresh || fresh.type !== 'article') return;

        if (isImageLinked(fresh, image.fullPath)) return; // already linked
        if (articleBlocksOf(fresh)) {
          await showToast(store.toastController, fill(store.sectionI18n.article_not_linked(), { name: fresh.name || fresh.title || key }));
          return;
        }

        const section = fresh as ArticleSection;
        const images = section.properties.images ?? [];

        const newImage: ImageConfig = {
          label,
          type: ImageType.Image,
          url: image.fullPath,
          actionUrl: '',
          altText: label,
          overlay: '',
        };
        const updated = { ...section, properties: { ...section.properties, images: [...images, newImage] } } as SectionModel;
        await store.sectionService.update(updated, store.currentUser());
      },
    };
  })
);
