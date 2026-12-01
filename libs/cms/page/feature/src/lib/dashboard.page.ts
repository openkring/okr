import { Component, computed, DestroyRef, effect, inject, input, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Meta } from '@angular/platform-browser';
import { ActionSheetController, ActionSheetOptions, IonButton, IonButtons, IonCol, IonContent, IonGrid, IonHeader, IonIcon, IonLabel, IonMenuButton, IonPopover, IonRow, IonTitle, IonToolbar } from '@ionic/angular';
import { READINESS_TIMEOUT_MS } from '@okr/shared-feature';
import { ArticleSection, ButtonSection, RoleName, SectionModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { createActionSheetButton, createActionSheetOptions, error, getColSizes } from '@okr/shared-util-angular';
import { hasRole, replaceSubstring, contextMenuId } from '@okr/shared-util-core';

import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { ArticleBlocksGate } from '@okr/cms-section-data-access';
import { SectionDispatcher, SectionStore } from '@okr/cms-section-feature';
import { offersImageUpload } from '@okr/cms-section-util';
import { FeatureStore } from '@okr/tenant-feature';
import { isWidgetVisible } from '@okr/tenant-util';

import { PageStore } from './page.store';
import { CONTENT_PAGE_ONLY_MENU_ITEMS } from './page-menu';

/**
 * Section types that get a column of their own on the multi-column (lg) dashboard, left to right after
 * the first column (every other section): notices in the middle, news on the right.
 */
const COLUMN_SECTION_TYPES: string[][] = [['notices'], ['news']];
const OWN_COLUMN_TYPES = COLUMN_SECTION_TYPES.flat();

/**
 * A section plus its position in the page, so the one-column layout keeps the page order.
 * `hidden`: the tenant does not show it; only edit mode lists such a section.
 */
interface DashboardItem { section: SectionModel; order: number; hidden: boolean; }

@Component({
  selector: 'okr-dashboard-page',
  standalone: true,
  imports: [
    SectionDispatcher, Menu, NgTemplateOutlet,
    SvgIconPipe,
    IonHeader, IonToolbar, IonButtons, IonButton, IonIcon, IonTitle, IonMenuButton, IonContent,
    IonGrid, IonRow, IonCol, IonLabel, IonPopover
  ],
  styles: [`
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
      width: 100%;
    }

    ion-content { --background: var(--ion-color-light); }
    okr-section { 
      width: 100%; 
      display: block; 
    }

    ion-grid {
      padding: 16px;
      max-width: 1400px;
      margin: 0 auto;
    }

    .section-item {
      padding: 8px;
    }

    /* Up to three columns from lg on (iPad landscape, desktop): the activity cards (invitations, chat,
       events, tasks) stack on the left, the Mitteilungen in the middle, news on the right — each
       column packs its own cards, so a short card no longer leaves a gap beside a tall one. Empty
       columns are left out. Below lg (and with a single column) the columns dissolve into the row
       and the sections follow the page order again. */
    .dashboard-column {
      display: contents;
    }
    @media (min-width: 992px) {
      ion-row.split {
        flex-wrap: nowrap;
        column-gap: 16px;
      }
      ion-row.split > .dashboard-column {
        display: block;
        flex: 1 1 0;
        min-width: 0;
      }
    }

    /* A section that decided to render nothing (e.g. invitations without open invitations) must not
       leave a 16px padding gap in the grid — collapse the whole column. */
    .section-item:has(.okr-section-hidden) {
      display: none;
    }

    .section-wrapper {
      background: var(--ion-color-light-contrast);
      border-radius: 12px;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
      overflow: hidden;
      transition: all 0.3s ease;
      display: flex;
      flex-direction: column;
    }

    .section-wrapper okr-section-dispatcher {
      flex: 1;
      display: block;
    }

    /* Card header styling */
    .section-wrapper ::ng-deep ion-card-header,
    .section-wrapper ::ng-deep h1,
    .section-wrapper ::ng-deep h2,
    .section-wrapper ::ng-deep h3 {
      background: var(--ion-color-light-shade);
      padding: 20px 24px;
      margin: 0;
      border-bottom: 1px solid var(--ion-color-step-150, #e0e0e0);
    }
    @media (prefers-color-scheme: dark) {
      .section-wrapper ::ng-deep ion-card-header,
      .section-wrapper ::ng-deep h1,
      .section-wrapper ::ng-deep h2,
      .section-wrapper ::ng-deep h3 {
        background: var(--ion-color-light-shade);
        border-bottom: 1px solid var(--ion-color-step-200, #2a2a2a);
      }
    }
    .section-wrapper ::ng-deep ion-card-header ion-card-title,
    .section-wrapper ::ng-deep ion-card-header ion-card-subtitle {
      padding: 0;
    }

    .section-wrapper ::ng-deep h1:first-child,
    .section-wrapper ::ng-deep h2:first-child,
    .section-wrapper ::ng-deep h3:first-child,
    .section-wrapper ::ng-deep ion-card-header:first-child {
      border-top-left-radius: 12px;
      border-top-right-radius: 12px;
    }

    .section-wrapper:hover {
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.15);
      transform: translateY(-2px);
    }

    .section-wrapper.editable {
      border: 3px solid;
      cursor: pointer;
    }

    .hidden-widget okr-section-dispatcher {
      opacity: 0.5;
    }

    .hidden-widget > ion-label {
      padding: 8px 24px;
    }

    .section-wrapper.state-draft {
    border-color: var(--ion-color-primary);
  }

  .section-wrapper.state-inReview {
    border-color: var(--ion-color-warning);
  }

  .section-wrapper.state-published {
    border-color: var(--ion-color-success);
  }

  .section-wrapper.state-cancelled,
  .section-wrapper.state-decommitted,
  .section-wrapper.state-archived {
    border-color: var(--ion-color-danger);
  }

    ion-item.edit-mode {
      --padding-start: 0;
      --inner-padding-end: 0;
    }

    /* Empty state styling */
    .empty-state {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 48px 24px;
      text-align: center;
      min-height: 400px;
    }

    .empty-state ion-icon {
      font-size: 80px;
      color: var(--ion-color-medium);
      margin-bottom: 16px;
    }

    .empty-state ion-label {
      font-size: 18px;
      color: var(--ion-color-medium-shade);
      margin-bottom: 24px;
    }

    .empty-state ion-button {
      --box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
    }

    @media (width <= 600px) {
      ion-grid {
        padding: 8px;
      }
      
      .section-item {
        padding: 4px;
      }

      .empty-state {
        padding: 32px 16px;
        min-height: 300px;
      }

      .empty-state ion-icon {
        font-size: 60px;
      }

      .empty-state ion-label {
        font-size: 16px;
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
              @if(editMode()) {
                <ion-button (click)="store.showCmsHelp()" [attr.aria-label]="store.i18n.cms_help_button()" [title]="store.i18n.cms_help_button()">
                  <ion-icon slot="icon-only" src="{{'info-circle' | svgIcon }}" />
                </ion-button>
              }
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
      @if(!isReady()) {
        <!-- nothing yet: a widget must not appear and then vanish, nor the empty text -->
      } @else if(isEmptyPage()) {
        @if(hasRole('contentAdmin') && store.pageSections().length === 0) {
          <div class="empty-state">
            <ion-icon src="{{'grid' | svgIcon }}"></ion-icon>
            <ion-label class="ion-text-wrap">{{ store.i18n.empty() }}</ion-label>
            <ion-button size="large" (click)="this.addSection()">
              <ion-icon slot="start" src="{{'add-circle' | svgIcon }}" />
              {{ store.i18n.add_label() }}
            </ion-button>
          </div>
        } @else { <!-- not contentAdmin; also: not logged-in for public content, or every section is hidden -->
          <div class="empty-state">
            <ion-icon src="{{'document' | svgIcon }}"></ion-icon>
            <ion-label class="ion-text-wrap">{{ store.i18n.empty_readonly() }}</ion-label>
          </div>
        }
      } @else {     <!-- page contains sections -->
        <ion-grid>
          <ion-row [class.split]="isSplit()">
            @for(column of columns(); track $index) {
              <div class="dashboard-column">
                @for(item of column; track item.section.okey) {
                  <ng-container *ngTemplateOutlet="sectionCol; context: { $implicit: item }" />
                }
              </div>
            }
          </ion-row>
        </ion-grid>
      }
    </ion-content>

    <ng-template #sectionCol let-item>
      @if(getColSizes(item.section.colSize); as colSizes) {
        <ion-col size="{{colSizes.size}}"
          class="section-item" (click)="showActions(item.section.okey)"
          [class.edit-mode]="editMode()" [style.order]="item.order"
          [attr.size-md]="colSizes.sizeMd" [attr.size-lg]="isSplit() ? 12 : colSizes.sizeLg"
        >
          <div class="section-wrapper state-{{ item.section.state }}" [class.editable]="editMode()" [class.hidden-widget]="item.hidden">
            @if(item.hidden) {
              <ion-label color="medium">{{ store.i18n.widget_hidden() }}</ion-label>
            }
            <okr-section-dispatcher [section]="item.section" [currentUser]="store.currentUser()" [editMode]="editMode()" [pageLocationKey]="page()?.locationKey ?? ''" />
          </div>
        </ion-col>
      }
    </ng-template>
  `
})
export class DashboardPage {
  protected readonly menuItemsStore = inject(MenuItemsStore);
  protected readonly store = inject(PageStore);
  private readonly sectionStore = inject(SectionStore);
  private readonly articleBlocksGate = inject(ArticleBlocksGate);
  private readonly featureStore = inject(FeatureStore);
  private readonly meta = inject(Meta);
  private readonly actionSheetController = inject(ActionSheetController);

  // inputs
  public contextMenuName = input<string>();
  /** `files-add` / `advent-preview` belong to the content page only; this page handles neither. */
  protected readonly hiddenMenuItems = [...CONTENT_PAGE_ONLY_MENU_ITEMS];
  public color = input('secondary');
  public showMenu = input(true);

  // derived signals
  protected tenantId = computed(() => this.store.tenantId());
  protected readonly popupId = contextMenuId('c_contentpage');
  protected editMode = signal(false);
  protected page = computed(() => this.store.page());
  // Which widgets the tenant shows is known once FeatureStore and app-config have settled (FeatureStore
  // alone does not wait for app-config when nobody is signed in). If that never happens (a listener
  // that does not answer), render on the defaults, like isFeatureEnabledGuard does.
  private readonly waitedLongEnough = signal(false);
  protected isReady = computed(() =>
    (this.featureStore.settled() && this.store.appStore.isAppConfigSettled()) || this.waitedLongEnough());
  // Accordion sections are not supported in Dashboard pages. Makes the implementation easier.
  // Like the content page: readers get published sections only, a contentAdmin sees all of them.
  // Hidden widgets are listed in edit mode only.
  private items = computed((): DashboardItem[] => {
    if (!this.isReady()) return [];
    const sections = this.store.pageSections();
    const readable = this.hasRole('contentAdmin') ? sections : sections.filter(s => s.state === 'published');
    return readable
      .map((section, order) => ({ section, order, hidden: !this.isShown(section) }))
      .filter(item => this.editMode() || !item.hidden);
  });
  protected isEmptyPage = computed(() => this.items().length === 0);
  /** The non-empty columns, left to right: every other section first, then one per COLUMN_SECTION_TYPES entry. */
  protected columns = computed((): DashboardItem[][] => {
    const items = this.items();
    return [
      items.filter(item => !OWN_COLUMN_TYPES.includes(item.section.type)),
      ...COLUMN_SECTION_TYPES.map(types => items.filter(item => types.includes(item.section.type))),
    ].filter(column => column.length > 0);
  });
  protected isSplit = computed(() => this.columns().length > 1);

  constructor() {
    effect(() => {
      const meta = this.store.meta();
      if (meta) {
        this.meta.addTags(meta);
      }
    });

    // Counted from app start, not from here: the route guard has already waited for the same signal.
    const timer = setTimeout(() => this.waitedLongEnough.set(true), Math.max(0, READINESS_TIMEOUT_MS - performance.now()));
    inject(DestroyRef).onDestroy(() => clearTimeout(timer));
  }

  /** Not hidden by the tenant, and the section's feature block is on. */
  private isShown(section: SectionModel): boolean {
    return isWidgetVisible(section, this.tenantId(), this.store.getConfigAttribute('hiddenWidgets'), this.featureStore.isEnabled());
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
      default: error(undefined, `ContentPage.onPopoverDismiss: unknown method ${selectedMethod}`);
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