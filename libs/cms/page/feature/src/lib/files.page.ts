import { Component, computed, inject, input } from '@angular/core';
import { IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonMenuButton, IonTitle, IonToolbar } from '@ionic/angular';

import { FILES_CONFIG_SHAPE, FilesConfig, FilesSection, RoleName } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { hasRole } from '@okr/shared-util-core';
import { DocumentList, FileViewService } from '@okr/content-document-feature';
import { DOCUMENT_I18N_KEYS, DocumentI18n, filesConfigListId } from '@okr/content-document-util';
import { I18nService } from '@okr/shared-i18n';

import { PageStore } from './page.store';

/**
 * A saved file view (spec 1.189 §3.6): a page of type `files` shows its first `files` section full-height,
 * as the file browser at the view's start folder with its preset filters. Its context menu is `c-files`;
 * «Ansicht bearbeiten» (`editView`) changes the view. A `files` page without a view yet offers content
 * admins «Ansicht einrichten».
 *
 * Until spec 1.189 this page type rendered sections like a blog page; no live page used it (checked
 * 2026-12-01), so nothing had to be migrated.
 */
@Component({
  selector: 'okr-files-page',
  standalone: true,
  imports: [
    DocumentList, SvgIconPipe,
    IonHeader, IonToolbar, IonButtons, IonButton, IonIcon, IonTitle, IonMenuButton, IonContent, IonItem, IonLabel,
  ],
  styles: [`
    :host { display: flex; flex-direction: column; height: 100%; width: 100%; }
    /* a flex column, like the ion-page a routed DocumentList gets: its ion-content takes the height
       left below the header. As a block of height 100%, ion-content was 100% tall UNDER the header and
       ran off the bottom by the header's height — the last entries could not be scrolled into view. */
    okr-document-list { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; overflow: hidden; }
  `],
  template: `
    @if (section(); as section) {
      <okr-document-list [listId]="listId()" [config]="config()" [view]="config().view"
        [contextMenuName]="contextMenuName() || 'disable'" [color]="color()" [showMenuButton]="showMenu()"
        (hostAction)="onHostAction($event)" />
    } @else {
      @if (showMenu()) {
        <ion-header>
          <ion-toolbar [color]="color()">
            <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
            <ion-title>{{ store.page()?.name }}</ion-title>
          </ion-toolbar>
        </ion-header>
      }
      <ion-content>
        <ion-item lines="none">
          <ion-label class="ion-text-wrap">{{ i18n.view_empty() }}</ion-label>
        </ion-item>
        @if (hasRole('contentAdmin')) {
          <ion-item lines="none">
            <ion-button (click)="setUp()">
              <ion-icon slot="start" src="{{ 'folder-open' | svgIcon }}" />
              {{ i18n.view_setup() }}
            </ion-button>
          </ion-item>
        }
      </ion-content>
    }
  `
})
export class FilesPage {
  protected readonly store = inject(PageStore);
  private readonly fileViewService = inject(FileViewService);
  protected readonly i18n = inject(I18nService).translateAll(DOCUMENT_I18N_KEYS) as DocumentI18n;

  // inputs
  public contextMenuName = input<string>();
  public color = input('secondary');
  public showMenu = input(true);

  /** the page's view: its first `files` section — readers get a published one only */
  protected readonly section = computed(() => this.store.pageSections()
    .filter(s => this.hasRole('contentAdmin') || s.state === 'published')
    .find((s): s is FilesSection => s.type === 'files'));
  /** the stored config over the defaults: a field added later is undefined on older sections */
  protected readonly config = computed((): FilesConfig => ({ ...FILES_CONFIG_SHAPE, ...(this.section()?.properties ?? {}) }));
  protected readonly listId = computed(() => filesConfigListId(this.config()));

  /** context-menu actions of `c-files` the file list hands up */
  protected async onHostAction(action: string): Promise<void> {
    const section = this.section();
    if (action !== 'editView' || !section) return;
    if (await this.fileViewService.edit(section, this.store.page())) this.store.reloadCurrentPage();
  }

  protected async setUp(): Promise<void> {
    const page = this.store.page();
    if (page && await this.fileViewService.setUp(page)) this.store.reloadCurrentPage();
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.store.currentUser());
  }
}
