import { inject, Injectable } from '@angular/core';
import { Router } from '@angular/router';
import { ModalController, ToastController } from '@ionic/angular';
import { firstValueFrom } from 'rxjs';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { DocumentModelName, FilesConfig, FilesSection, FolderModel, MenuItemModel, PageModel } from '@okr/shared-models';
import { error, navigateByUrl } from '@okr/shared-util-angular';
import { getMenuIndex, resolveMenuLabelKey } from '@okr/cms-menu-util';
import { MenuService } from '@okr/cms-menu-data-access';
import { PageService } from '@okr/cms-page-data-access';
import { SectionService } from '@okr/cms-section-data-access';
import { createSection } from '@okr/cms-section-util';
import { FileViewEditModal } from '@okr/content-document-ui';
import { DOCUMENT_I18N_KEYS, DocumentI18n, filesConfigOf, FileViewFormModel, fileViewRoleNeeded, newFileViewFormModel, ROOT_LIST_ID } from '@okr/content-document-util';
import { FolderService } from '@okr/content-folder-data-access';
import { buildFolderTreeRows } from '@okr/content-folder-util';

/** The page type a saved view lives on, and the context menu of that page (spec 1.189 §3.6). */
export const FILES_PAGE_TYPE = 'files';
export const FILES_CONTEXT_MENU = 'c-files';

/**
 * Saved file views (spec 1.189 §3.5–3.6): publish a folder as a view, edit a saved view.
 *
 * A saved view is three documents, written in this order:
 *   1. a `files` section with the view's `FilesConfig`,
 *   2. a page of type `files` listing that section,
 *   3. a tenant-owned `navigate` menu row `/private/<page>/c-files`, appended to the chosen menu.
 * A failure undoes the documents already written (archive, as every delete here does), so no page
 * without a row and no row without a page is left behind.
 */
@Injectable({ providedIn: 'root' })
export class FileViewService {
  private readonly appStore = inject(AppStore);
  private readonly modalController = inject(ModalController);
  private readonly toastController = inject(ToastController);
  private readonly i18nService = inject(I18nService);
  private readonly router = inject(Router);
  private readonly folderService = inject(FolderService);
  private readonly sectionService = inject(SectionService);
  private readonly pageService = inject(PageService);
  private readonly menuService = inject(MenuService);
  private readonly i18n = this.i18nService.translateAll(DOCUMENT_I18N_KEYS) as DocumentI18n;

  /**
   * «Als Ansicht veröffentlichen»: asks for title, filters and the menu, then writes section, page and
   * menu row and opens the new page. The view starts at `folder`, locked to it, with `base`'s settings.
   * @returns the key of the new page, or undefined when cancelled or failed
   */
  public async publish(folder: FolderModel, base: FilesConfig): Promise<string | undefined> {
    const tenantId = this.appStore.tenantId();
    const currentUser = this.appStore.currentUser();
    const rootMenu = `main_${tenantId}`;
    const menus = await this.menuService.listOnce();
    const parents = menus.filter(m => m.name === rootMenu || m.action === 'sub');
    const menuLabels = await Promise.all(parents.map(m => m.name === rootMenu
      ? Promise.resolve(this.i18n.view_main_menu())
      : this.translate(resolveMenuLabelKey(m.label ?? m.name, { version: '' }))));
    // the main menu first, the submenus by their label
    const order = parents.map((m, i) => ({ name: m.name, label: menuLabels[i] || m.name }))
      .sort((a, b) => (a.name === rootMenu ? -1 : b.name === rootMenu ? 1 : a.label.localeCompare(b.label, 'de')));

    const view = newFileViewFormModel({ ...base, folder: folder.okey, lockToFolder: true }, folder.title || folder.name, rootMenu);
    const data = await this.openModal('publish', view, order.map(o => o.name), order.map(o => o.label));
    if (!data) return undefined;

    const config = filesConfigOf(data, base);
    const title = data.title.trim();

    const section = createSection('files', tenantId) as FilesSection;
    section.name = title;
    section.state = 'published';
    section.properties = config;
    const sectionKey = await this.sectionService.create(section, currentUser);
    if (!sectionKey) return this.fail();

    const page = new PageModel(tenantId);
    page.name = title;
    page.title = title;
    page.type = FILES_PAGE_TYPE;
    page.state = 'published';
    page.isPrivate = true;
    page.sections = [sectionKey];
    const pageKey = await this.pageService.create(page, currentUser);
    if (!pageKey) return this.fail({ section: { ...section, okey: sectionKey } });

    const row = new MenuItemModel(tenantId);
    row.name = `files-${pageKey}`;
    row.action = 'navigate';
    row.url = `/private/${pageKey}/${FILES_CONTEXT_MENU}`;
    row.label = title;   // a plain label: the menu shows text that does not start with '@' as it is
    row.icon = 'folder-open';
    row.roleNeeded = fileViewRoleNeeded(data);
    row.index = getMenuIndex(row);
    const rowKey = await this.menuService.create(row, currentUser);
    const undo = { section: { ...section, okey: sectionKey }, page: { ...page, okey: pageKey } };
    if (!rowKey) return this.fail(undo);

    // re-read the parent right before the append: another admin may have changed it since the modal opened
    const parent = (await this.menuService.listOnce()).find(m => m.name === data.parentMenu);
    if (!parent) return this.fail({ ...undo, row: { ...row, okey: rowKey } });
    const children = parent.menuItems ?? [];
    if (!children.includes(row.name)) {
      const updated = await this.menuService.update({ ...parent, menuItems: [...children, row.name] }, currentUser);
      if (!updated) return this.fail({ ...undo, row: { ...row, okey: rowKey } });
    }
    await navigateByUrl(this.router, row.url);
    return pageKey;
  }

  /**
   * «Ansicht bearbeiten» on a saved view: changes the section's config and, when the title changed,
   * the page's name. The menu row keeps its label — it is edited in the menu editor like any other row.
   * @returns true when something was saved
   */
  public async edit(section: FilesSection, page?: PageModel): Promise<boolean> {
    const currentUser = this.appStore.currentUser();
    const view = newFileViewFormModel(section.properties, page?.title || page?.name || section.name);
    const data = await this.openModal('edit', view);
    if (!data) return false;
    const saved = await this.sectionService.update({ ...section, properties: filesConfigOf(data, section.properties) }, currentUser);
    if (!saved) return false;
    const title = data.title.trim();
    if (page && title && title !== (page.title || page.name)) {
      await this.pageService.update({ ...page, name: title, title }, currentUser);
    }
    return true;
  }

  /**
   * «Ansicht einrichten» on a `files` page that has no view yet (a page created in the page editor):
   * asks for the view, creates its section and lists it first on the page.
   * @returns true when the page got its view
   */
  public async setUp(page: PageModel): Promise<boolean> {
    const tenantId = this.appStore.tenantId();
    const currentUser = this.appStore.currentUser();
    const section = createSection('files', tenantId) as FilesSection;
    const data = await this.openModal('edit', newFileViewFormModel(section.properties, page.title || page.name));
    if (!data) return false;
    section.name = data.title.trim() || page.name;
    section.state = 'published';
    section.properties = filesConfigOf(data, section.properties);
    const sectionKey = await this.sectionService.create(section, currentUser);
    if (!sectionKey) return false;
    const saved = await this.pageService.update({ ...page, sections: [sectionKey, ...(page.sections ?? [])] }, currentUser);
    if (!saved) {
      await this.sectionService.delete({ ...section, okey: sectionKey }, currentUser);
      return false;
    }
    return true;
  }

  /** Opens the view modal with the start-folder, type and tag options of this tenant. */
  private async openModal(mode: 'publish' | 'edit', view: FileViewFormModel, menuNames: string[] = [], menuLabels: string[] = []): Promise<FileViewFormModel | undefined> {
    const folders = await firstValueFrom(this.folderService.list());
    const rows = buildFolderTreeRows(folders);
    const modal = await this.modalController.create({
      component: FileViewEditModal,
      componentProps: {
        mode,
        view,
        currentUser: this.appStore.currentUser(),
        // the start folder: the virtual root, then the tree, indented by level
        folderNames: [ROOT_LIST_ID, ...rows.map(r => r.folder.okey)],
        folderLabels: [this.i18n.root(), ...rows.map(r => `${' '.repeat(r.depth)}${r.folder.title || r.folder.name}`)],
        typeCategory: this.appStore.getCategory('document_type'),
        menuNames,
        menuLabels,
        allTags: this.appStore.getTags(DocumentModelName),
      },
    });
    await modal.present();
    const { data, role } = await modal.onDidDismiss<FileViewFormModel>();
    return role === 'confirm' ? data : undefined;
  }

  private async translate(key: string): Promise<string> {
    return key.startsWith('@') ? await firstValueFrom(this.i18nService.translate(key)) : key;
  }

  /** Undoes what was written, in reverse order, and reports the failure. */
  private async fail(undo: { section?: FilesSection; page?: PageModel; row?: MenuItemModel } = {}): Promise<undefined> {
    const currentUser = this.appStore.currentUser();
    if (undo.row) await this.menuService.delete(undo.row, currentUser);
    if (undo.page) await this.pageService.delete(undo.page, currentUser);
    if (undo.section) await this.sectionService.delete(undo.section, currentUser);
    error(this.toastController, this.i18n.view_error(), true);
    return undefined;
  }
}
