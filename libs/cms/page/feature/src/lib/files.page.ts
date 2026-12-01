import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { Meta } from '@angular/platform-browser';
import { ActionSheetController, ActionSheetOptions, IonButton, IonButtons, IonCol, IonContent, IonGrid, IonHeader, IonIcon, IonItem, IonLabel, IonMenuButton, IonPopover, IonRow, IonTitle, IonToolbar } from '@ionic/angular';
import { ArticleSection, ButtonSection, RoleName } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { createActionSheetButton, createActionSheetOptions, error, getColSizes } from '@okr/shared-util-angular';
import { hasRole, replaceSubstring, contextMenuId } from '@okr/shared-util-core';

import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { ArticleBlocksGate } from '@okr/cms-section-data-access';
import { SectionDispatcher, SectionStore } from '@okr/cms-section-feature';
import { offersImageUpload } from '@okr/cms-section-util';

import { PageStore } from './page.store';
import { CONTENT_PAGE_ONLY_MENU_ITEMS } from './page-menu';

@Component({
  selector: 'okr-files-page',
  standalone: true,
  imports: [
    SectionDispatcher, Menu,
    SvgIconPipe,
    IonHeader, IonToolbar, IonButtons, IonButton, IonIcon, IonTitle, IonMenuButton, IonContent,
    IonGrid, IonRow, IonCol, IonItem, IonLabel, IonPopover
  ],
  providers: [SectionStore],
  styles: [`
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
      width: 100%;
    }

  okr-section { width: 100%; display: block; }

  .section-wrapper.editable {
    border: 3px solid;
    border-radius: 8px;
    border-color: yellow;
    margin: 8px 0;
    padding: 4px;
    width: calc(100% - 16px);
    cursor: pointer;
  }

  ion-item.edit-mode {
    --padding-start: 0;
    --inner-padding-end: 0;
  }

@media (width <= 600px) {
    .section-item {
    --padding-start: 2px;
    --inner-padding-end: 2px;
  }
}

@media print {
  @page {
    size: A4;
    margin: 15mm;
  }

  /* FORCE FULL HEIGHT */
  html, body, ion-app, ion-router-outlet {
    height: auto !important;
    overflow: visible !important;
  }

  ion-content {
    --offset-bottom: 0px !important;
    --overflow: visible !important;
    overflow: visible !important;
    contain: none !important;
  }

  /* PRINT CONTAINER */
  .print-content {
    display: block !important;
    width: 210mm;
    min-height: 297mm;
    padding: 15mm;
    box-sizing: border-box;
    page-break-after: always;
    overflow: visible !important;
    position: relative !important;
  }

  /* ENSURE CHILDREN DON'T CLIP */
  .print-content > * {
    break-inside: avoid;
    page-break-inside: avoid;
  }

  /* FORCE PAGE BREAKS */
  .page-break {
    page-break-before: always;
    height: 0;
  }

  /* HIDE UI */
  ion-header, ion-footer, ion-toolbar, .print-btn, .no-print {
    display: none !important;
  }
}
`],
  template: `
    @if(showMenu()) {
      <ion-header>
        <ion-toolbar [color]="color()" id="bkheader">
          <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
          <ion-title>{{ store.page()?.name }}</ion-title>
          @if(hasRole('contentAdmin')) {
            <ion-buttons slot="end">
              @if(contextMenuName(); as contextMenuName) {
                @if (menuItemsStore.canOpen(contextMenuName)) {
                  <ion-button id="{{ popupId }}">
                    <ion-icon slot="icon-only" src="{{'ellipsis-vertical' | svgIcon }}" />
                  </ion-button>
                  <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true"  (ionPopoverDidDismiss)="onPopoverDismiss($event)" >
                    <ng-template>
                      <ion-content>
                        <okr-menu [menuName]="contextMenuName" [excludeNames]="hiddenMenuItems" [toggleStates]="{ toggleEditMode: editMode() }"/>
                      </ion-content>
                    </ng-template>
                  </ion-popover>
                }
              }
            </ion-buttons>
          }
        </ion-toolbar>
      </ion-header>
    }
    <ion-content class="ion-no-padding">
      @if(hasRole('contentAdmin')) {
        @if(isEmptyPage()) {
          <ion-item lines="none">
            <ion-label class="ion-text-wrap">{{ store.i18n.empty() }}</ion-label>
          </ion-item>
          <ion-item lines="none">
            <ion-button (click)="this.addSection()">
              <ion-icon slot="start" src="{{'add-circle' | svgIcon }}" />
              {{ store.i18n.add_label() }}
            </ion-button>
          </ion-item>
        } @else {     <!-- page contains sections -->
          <ion-grid>
            <ion-row>
              @for(section of sections(); track section.okey) {
                @if(getColSizes(section.colSize); as colSizes) {
                  <ion-col size="{{colSizes.size}}" 
                    class="section-item" (click)="showActions(section.okey)"
                    [class.edit-mode]="editMode()"
                    [attr.size-md]="colSizes.sizeMd" [attr.size-lg]="colSizes.sizeLg"
                  >
                    @if(editMode()) {
                      <div class="section-wrapper" [class.editable]="editMode()">
                        <okr-section-dispatcher [isFirst]="$first" [section]="section" [currentUser]="store.currentUser()" [editMode]="editMode()" />
                      </div>  
                    } @else {
                      <okr-section-dispatcher [isFirst]="$first" [section]="section" [currentUser]="store.currentUser()" [editMode]="editMode()" />
                    }
                  </ion-col>
                }
              }
            </ion-row>
          </ion-grid>
        }
      } @else { <!-- not contentAdmin; also: not logged-in for public content -->
        @if(isEmptyPage()) {
          <ion-item lines="none">
            <ion-label class="ion-text-wrap">{{ store.i18n.empty_readonly() }}</ion-label>
          </ion-item>
        } @else {
          <div class="print-content" #printContent>
            @for(section of sections(); track section.okey) {
              <okr-section-dispatcher [isFirst]="$first" [section]="section" [currentUser]="store.currentUser()" [editMode]="editMode()" />
            } 
          </div>
        }
      }
    </ion-content>
  `
})
export class FilesPage {
  protected readonly menuItemsStore = inject(MenuItemsStore);
  protected store = inject(PageStore);
  private sectionStore = inject(SectionStore);
  private readonly articleBlocksGate = inject(ArticleBlocksGate);
  private readonly meta = inject(Meta);
  private actionSheetController = inject(ActionSheetController);

  // inputs
  public contextMenuName = input<string>();
  /** `files-add` / `advent-preview` belong to the content page only; this page handles neither. */
  protected readonly hiddenMenuItems = [...CONTENT_PAGE_ONLY_MENU_ITEMS];
  public color = input('secondary');
  public showMenu = input(true);

  // derived signals
  protected tenantId = computed(() => this.store.tenantId());
  protected readonly popupId = contextMenuId('c_blogpage');
  protected editMode = signal(false);
  protected page = computed(() => this.store.page());
  // Accordion sections are not supported in Blog pages. Makes the implementation easier.
  // Like the content page: readers get published sections only, a contentAdmin sees all of them.
  protected sections = computed(() => {
    const sections = this.store.pageSections();
    return this.hasRole('contentAdmin') ? sections : sections.filter(s => s.state === 'published');
  });
  protected isEmptyPage = computed(() => this.sections().length === 0);


  constructor() {
    effect(() => {
      const meta = this.store.meta();
      if (meta) {
        this.meta.addTags(meta);
      }
    });
  }

  /******************************* actions *************************************** */
  /** Switches edit mode. The gate decides whether «Bild hochladen» is offered (spec 1.175 §7.6). */
  protected toggleEditMode(): void {
    this.editMode.update(value => !value);
    if (this.editMode()) void this.articleBlocksGate.load();
  }

  public async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return; // dismissed without choosing an item (backdrop/escape) — not an error
    switch(selectedMethod) {
      case 'toggleEditMode':  this.toggleEditMode(); break;
      case 'editPage': {
        const page = this.store.page();
        if (page) {
          await this.store.edit(page, false);
        }
        break;
      }
      case 'sortSections':  await this.store.sortSections(); break;
      case 'selectSection': await this.store.selectSection(); break;
      case 'addSection':    await this.addSection(); break;
      case 'exportRaw': await this.store.export("raw"); break;
      case 'print': await this.store.print(); break;
      default: error(undefined, `FilesPage.onPopoverDismiss: unknown method ${selectedMethod}`);
    }
  }

  protected async addSection(): Promise<void> {
    const sectionId = await this.sectionStore.add(false);
    if (sectionId) {
      this.store.addSectionById(sectionId);
    }
  }

  /**
   * Displays an ActionSheet with all possible actions on a Page. Only actions are shown, that the user has permission for.
   * After user selected an action this action is executed.
   * @param sectionId 
   */
  protected async showActions(sectionId: string): Promise<void> {
    if (this.editMode()) {
      const id = replaceSubstring(sectionId, '@TID@', this.tenantId());
      this.sectionStore.setSectionId(id);

      // Section will be available via the store's rxResource
      // No need to poll - the UI will update when data loads
      const actionSheetOptions = createActionSheetOptions(this.store.i18n.as_title());
      this.addActionSheetButtons(actionSheetOptions);
      await this.executeActions(actionSheetOptions, sectionId);
    }
  }

  /**
   * Fills the ActionSheet with all possible actions, considering the user permissions.
   */
  private addActionSheetButtons(actionSheetOptions: ActionSheetOptions): void {
    if (hasRole('contentAdmin', this.store.appStore.currentUser())) {
      actionSheetOptions.buttons.push(createActionSheetButton('section.edit', this.store.i18n.section_edit(), this.store.imgixBaseUrl(), 'edit'));
      if (offersImageUpload(this.sectionStore.section(), this.articleBlocksGate.open())) {
        actionSheetOptions.buttons.push(createActionSheetButton('section.image.upload', this.store.i18n.upload_image(), this.store.imgixBaseUrl(), 'upload'));
      }
      if (this.sectionStore.section()?.type === 'button') {
        actionSheetOptions.buttons.push(createActionSheetButton('section.file.upload', this.store.i18n.upload_file(), this.store.imgixBaseUrl(), 'upload'));
      }
      actionSheetOptions.buttons.push(createActionSheetButton('page.removesection', this.store.i18n.section_remove(), this.store.imgixBaseUrl(), 'trash'));
      actionSheetOptions.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.store.imgixBaseUrl(), 'cancel'));
      if (actionSheetOptions.buttons.length === 1) { // only cancel button
        actionSheetOptions.buttons = [];
      }
    }
  }

  /**
   * Displays the ActionSheet, waits for the user to select an action and executes the selected action.
   * @param actionSheetOptions 
   * @param sectionId 
   */
  private async executeActions(actionSheetOptions: ActionSheetOptions, sectionId: string): Promise<void> {
    if (actionSheetOptions.buttons.length > 0) {
      const actionSheet = await this.actionSheetController.create(actionSheetOptions);
      await actionSheet.present();
      const { data } = await actionSheet.onDidDismiss();
      if (!data) return;
      switch (data.action) {
        case 'page.removesection':
          if (sectionId) {
            await this.store.removeSectionById(sectionId);
          }
          break;
        case 'section.edit':
          await this.sectionStore.edit(this.sectionStore.section(), false);
          break;
        case 'section.image.upload':
          await this.sectionStore.uploadImage(this.sectionStore.section() as ArticleSection);
          break;
        case 'section.file.upload':
          await this.sectionStore.uploadFile(this.sectionStore.section() as ButtonSection);
          break;

      }
    }
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.store.currentUser());
  }

  /**
   * Parses a col size config string (e.g. "6,4,3") and returns an object for attribute binding.
   * { size: 6, sizeMd: 4, sizeLg: 3 }
   */
  protected getColSizes(colSizeConfig: string): { size?: number, sizeMd?: number, sizeLg?: number } {
    return getColSizes(colSizeConfig);
  }
}