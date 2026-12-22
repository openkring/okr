import { Component, computed, DestroyRef, effect, ElementRef, inject, input, signal, viewChild, viewChildren } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Meta } from '@angular/platform-browser';
import { ActivatedRoute } from '@angular/router';
import { ActionSheetController, ActionSheetOptions, IonButton, IonButtons, IonCol, IonContent, IonGrid, IonHeader, IonIcon, IonItem, IonLabel, IonMenuButton, IonPopover, IonRow, IonTitle, IonToolbar } from '@ionic/angular';
import { AccordionSection, ArticleSection, ButtonSection, RoleName, SectionModel } from '@okr/shared-models';
import { DEFAULT_ACCEPT_ATTRIBUTE } from '@okr/shared-constants';
import { FILE_SOURCE_PICKER } from '@okr/shared-config';
import { SvgIconPipe } from '@okr/shared-pipes';
import { createActionSheetButton, createActionSheetOptions, error, getColSizes } from '@okr/shared-util-angular';
import { hasRole, contextMenuId } from '@okr/shared-util-core';
import { ArticleBlocksGate } from '@okr/cms-section-data-access';
import { offersImageUpload, parseSectionWidths } from '@okr/cms-section-util';

import { Menu } from '@okr/cms-menu-feature';
import { SectionDispatcher, SectionStore } from '@okr/cms-section-feature';

import { PageStore } from './page.store';
import { scrollToFragment } from './fragment-scroll';

@Component({
  selector: 'okr-content-page',
  standalone: true,
  imports: [
    SectionDispatcher, Menu,
    SvgIconPipe,
    IonHeader, IonToolbar, IonButtons, IonButton, IonIcon, IonTitle, IonMenuButton, IonContent,
    IonGrid, IonRow, IonCol, IonItem, IonLabel, IonPopover
  ],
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
    margin: 8px 0;
    padding: 4px;
    width: calc(100% - 16px);
    cursor: pointer;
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

  /* reader view: each section spans its colSize of 12 columns (phone / md / lg, as the editor's ion-col
     size / size-md / size-lg); narrower neighbours stand side by side. Print keeps the stacked block layout. */
  @media screen {
    .print-content { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); align-items: start; }
    .section-cell { grid-column: span var(--w-sm, 12); min-width: 0; }
  }
  @media screen and (min-width: 768px) {
    .section-cell { grid-column: span var(--w-md, 12); }
  }
  @media screen and (min-width: 992px) {
    .section-cell { grid-column: span var(--w-lg, 12); }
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

  ion-grid, ion-row {
    height: 100%;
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
    @if(albumSection()) {
      <!-- The menu's 'files-add' item renders a <label for="doc-files-input"> — Safari only opens the
           dialog from a trusted click, not from the popover-dismiss event. Same pattern (and id) as
           the document list; kept outside all Ionic components so the label lookup crosses no shadow root. -->
      <input id="doc-files-input" type="file" multiple
             [accept]="acceptMimeTypes"
             style="position:fixed;top:-100px;left:-100px;width:1px;height:1px;opacity:0;"
             (click)="onFileInputClick($event)"
             (change)="onFilesSelected($event)" />
    }
    @if(showMenu()) {
      <ion-header>
        <ion-toolbar [color]="color()" id="bkheader">
          <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
          <ion-title>{{ store.page()?.name }}</ion-title>
          @if(canOpenContextMenu()) {
            <ion-buttons slot="end">
              @if(editMode()) {
                <ion-button (click)="store.showCmsHelp()" [attr.aria-label]="store.i18n.cms_help_button()" [title]="store.i18n.cms_help_button()">
                  <ion-icon slot="icon-only" src="{{'info-circle' | svgIcon }}" />
                </ion-button>
              }
              <ion-button id="{{ popupId }}">
                <ion-icon slot="icon-only" src="{{'ellipsis-vertical' | svgIcon }}" />
              </ion-button>
              @if(contextMenuName(); as contextMenuName) {
                <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true"  (ionPopoverDidDismiss)="onPopoverDismiss($event)" >
                  <ng-template>
                    <ion-content>
                      <okr-menu [menuName]="contextMenuName" [forceVisible]="groupAdmin()" [excludeNames]="hiddenMenuItems()" [toggleStates]="{ toggleEditMode: editMode(), togglePreview: adventPreview() }"/>
                    </ion-content>
                  </ng-template>
                </ion-popover>
              }
            </ion-buttons>
          }
        </ion-toolbar>
      </ion-header>
    }
    <ion-content class="ion-no-padding" #printRoot>
      @if(isEditable()) {
        @if(isEmptyPage()) {
          <ion-item lines="none">
            <ion-label class="ion-text-wrap">{{ store.i18n.empty() }}</ion-label>
          </ion-item>
          <ion-item lines="none">
            <ion-button (click)="this.addSection()">
              <ion-icon slot="start" src="{{'add-circle' | svgIcon }}" />
              {{ store.i18n.add_section() }}
            </ion-button>
          </ion-item>
        } @else {     <!-- page contains sections -->
          <ion-grid>
            <ion-row>
              @for(section of visibleSections(); track section.okey) {
                @if(getColSizes(section.colSize); as colSizes) {
                  <ion-col size="{{colSizes.size}}" [id]="section.okey"
                    class="section-item" (click)="showActions(section)"
                    [class.edit-mode]="editMode()"
                    [attr.size-md]="colSizes.sizeMd" [attr.size-lg]="colSizes.sizeLg"
                  >
                    @if(editMode()) {
                      <div class="section-wrapper editable state-{{ section.state }}">
                        <okr-section-dispatcher [isFirst]="$first" [section]="section" [currentUser]="store.currentUser()" [editMode]="editMode()" [pageLocationKey]="page()?.locationKey ?? ''" />
                      </div>  
                    } @else {
                      <okr-section-dispatcher [isFirst]="$first" [section]="section" [currentUser]="store.currentUser()" [editMode]="editMode()" [pageLocationKey]="page()?.locationKey ?? ''" />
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
            @for(section of visibleSections(); track section.okey) {
              <div [id]="section.okey" class="section-cell" [style]="widthStyle(section)">
                <okr-section-dispatcher [isFirst]="$first" [section]="section" [currentUser]="store.currentUser()" [editMode]="editMode()" [pageLocationKey]="page()?.locationKey ?? ''" />
              </div>
            }
          </div>
        }
      }
    </ion-content>
  `
})
export class ContentPage {
  protected store = inject(PageStore);
  private sectionStore = inject(SectionStore);
  private readonly articleBlocksGate = inject(ArticleBlocksGate);
  private readonly meta = inject(Meta);
  private actionSheetController = inject(ActionSheetController);
  private route = inject(ActivatedRoute);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private ionContent = viewChild(IonContent);
  // `#printRoot` is on <ion-content> (a component), so we must read the host
  // element explicitly — otherwise viewChild returns the IonContent instance
  // and `.nativeElement` is undefined ("no renderer container").
  private printRoot = viewChild('printRoot', { read: ElementRef });
  private sectionDispatchers = viewChildren(SectionDispatcher);
  private routeFragment = toSignal(this.route.fragment);
  private scrolledFragment = '';
  private cancelFragmentScroll?: () => void;

  // inputs
  public contextMenuName = input<string>();
  public color = input('secondary');
  public showMenu = input(true);
  public groupAdmin = input(false);

  protected isEditable = computed(() => this.hasRole('contentAdmin') || this.groupAdmin());

  // derived signals
  protected tenantId = computed(() => this.store.tenantId());
  protected showDebugInfo = computed(() => this.store.showDebugInfo());
  protected readonly popupId = contextMenuId('c_contentpage');
  protected editMode = signal(false);
  /** Whether edit mode is active. Public so a parent (group view) can reflect it in a hoisted toggle menu item. */
  public isEditModeActive(): boolean {
    return this.editMode();
  }
  /**
   * Context-menu items that change the page structure. They are only offered in edit mode;
   * read-only mode keeps the edit-mode toggle, print, export and the album file upload.
   */
  private static readonly EDIT_MODE_ONLY_MENU_ITEMS = ['cp-sort-sections', 'cp-select-section', 'cp-add-section', 'page-edit'];
  protected albumSection = computed(() => this.sectionDispatchers().map(d => d.albumSection()).find(Boolean));
  private adventSections = computed(() => this.sectionDispatchers().map(d => d.adventSection()).filter(a => !!a));
  protected adventPreview = computed(() => this.adventSections().some(a => a.preview()));
  protected hiddenMenuItems = computed(() => [
    ...(this.editMode() ? [] : ContentPage.EDIT_MODE_ONLY_MENU_ITEMS),
    // Uploading needs an album to upload into — AND a folder the user may write to. The
    // second half mirrors the `docs` create rule (see canUploadIntoFolder): without it a plain
    // member was offered the upload on any album and got "Missing or insufficient permissions"
    // once the files were already picked.
    ...(this.albumSection()?.canUpload() ? [] : ['files-add']),
    // `editmode-toggle` is ONE menuItems document shared with the resource and document lists,
    // so its `roleNeeded` cannot be raised to `contentAdmin` without stripping edit mode there
    // too. The page therefore hides it itself: a registered user reaches this menu only for the
    // album upload and must not be able to switch the page into edit mode.
    ...(this.isEditable() ? [] : ['editmode-toggle']),
    // the advent preview only means something on a page that shows an advent calendar, and only
    // read-only: in edit mode the door interactions would get in the way of the section edits
    ...(this.adventSections().length > 0 && !this.editMode() ? [] : ['advent-preview']),
  ]);

  /**
   * Who gets the toolbar's context-menu button.
   *
   * Content admins and group admins always do. A plain `registered` user does too, but ONLY on a
   * page that actually has an album: the menu then offers them print, the raw export and — on a
   * folder that permits it (`canUpload`) — the file upload, while every structural item — the edit-mode toggle itself,
   * sort/select/add section and page-edit — is gated `contentAdmin` in the `menuItems`
   * documents, so they cannot reach edit mode at all. On a page without an album the menu would
   * hold nothing they may do, so the button stays hidden rather than opening an empty popover.
   *
   * Without a menu name (the route's `/c-…` segment, e.g. a `menuItems` url missing it) there is
   * no popover at all, so the button would sit there dead — it is hidden then too.
   */
  protected canOpenContextMenu = computed(() => !!this.contextMenuName() && (this.isEditable() || !!this.albumSection()));

  protected page = computed(() => this.store.page());
  protected sections = computed(() => this.store.pageSections());
  protected isEmptyPage = computed(() => this.sections().length === 0);

  /**
   * Get all nested section IDs from accordion sections.
   * These sections are rendered inside accordions via content projection,
   * so they should be excluded from the top-level section list.
   */
  private nestedSectionIds = computed(() => {
    const nestedIds = new Set<string>();
    this.sections()
      .filter(s => s.type === 'accordion')
      .forEach(section => {
        const accordion = section as AccordionSection;
        accordion.properties.items.forEach(item => {
          if (item.key) nestedIds.add(item.key);
        });
      });
    return nestedIds;
  });

  /**
   * Get only top-level sections (exclude nested accordion sections).
   * Nested sections are rendered inside their parent accordions via content projection,
   * so they shouldn't appear at the top level to avoid duplication.
   * 
   * For regular users, only show published sections.
   * For contentAdmin users, show all sections regardless of state.
   */
  protected visibleSections = computed(() => {
    const nested = this.nestedSectionIds();
    
    return this.sections().filter(s => {
      // Exclude nested sections
      if (nested.has(s.okey)) return false;
      
      // ContentAdmin and group admins see all sections
      if (this.isEditable()) return true;
      
      // Regular users only see published sections
      return s.state === 'published';
    });
  });

  constructor() {
    effect(() => {
      const meta = this.store.meta();
      if (meta) {
        this.meta.addTags(meta);
      }
    });
    // Jump to the section named in the url fragment, once per fragment (see BlogPage).
    effect(() => {
      const fragment = this.routeFragment();
      if (!fragment || this.visibleSections().length === 0 || fragment === this.scrolledFragment) return;
      this.scrolledFragment = fragment;
      this.cancelFragmentScroll?.();
      this.cancelFragmentScroll = scrollToFragment(this.host.nativeElement, () => this.ionContent(), fragment);
    });
    inject(DestroyRef).onDestroy(() => this.cancelFragmentScroll?.());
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
      case 'togglePreview': {
        const preview = !this.adventPreview();
        this.adventSections().forEach(a => a.setPreview(preview));
        break;
      }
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
      case 'print': await this.store.print(this.printRoot()?.nativeElement, this.visibleSections()); break;
      case 'addFiles': break; // handled by the toolbar label→input (Safari-compatible)
      default: error(undefined, `ContentPage.onPopoverDismiss: unknown method ${selectedMethod}`);
    }
  }

  protected readonly acceptMimeTypes = DEFAULT_ACCEPT_ATTRIBUTE;
  private readonly filePicker = inject(FILE_SOURCE_PICKER, { optional: true });

  /**
   * The menu row 'files-add' activates the hidden input. With the app's file-source picker that click
   * opens the source sheet instead: «Aus den Dokumenten» links a stored document into the album's folder
   * (no re-upload), «Hochladen» opens the file dialog from the sheet's own tap (Safari).
   */
  protected onFileInputClick(event: Event): void {
    const album = this.albumSection();
    if (!this.filePicker || !album) return;
    event.preventDefault();
    void this.filePicker.pick({ preset: 'document', multiple: true }).then(async (result) => {
      if (result.kind === 'files') await album.addFiles(result.files);
      else if (result.kind === 'documents') await album.linkDocuments(result.documents);
    }).catch((ex: unknown) => album.addFailed(ex));
  }

  /**
   * Upload the picked files into the album section of this page. The album owns the folder the
   * user has browsed to, so the upload is delegated to it rather than handled here.
   */
  protected async onFilesSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    await this.albumSection()?.addFiles(files);
  }

  protected async addSection(): Promise<void> {
    const allowedTypes = await this.sectionStore.allowedTypesForPage(this.page()?.okey);
    const sectionId = await this.sectionStore.add(false, allowedTypes, this.page()?.okey);
    if (sectionId) {
      this.store.addSectionById(sectionId);
    }
  }

  /**
   * Displays an ActionSheet with all possible actions on a Page. Only actions are shown, that the user has permission for.
   * After user selected an action this action is executed.
   * @param sectionId 
   */
  protected async showActions(section: SectionModel): Promise<void> {
    if (this.editMode()) {
      const actionSheetOptions = createActionSheetOptions(this.store.i18n.as_title());
      this.addActionSheetButtons(actionSheetOptions, section);
      await this.executeActions(actionSheetOptions, section);
    }
  }

  /**
   * Fills the ActionSheet with all possible actions, considering the user permissions.
   */
  private addActionSheetButtons(actionSheetOptions: ActionSheetOptions, section: SectionModel): void {
    if (this.isEditable()) {
      actionSheetOptions.buttons.push(createActionSheetButton('section.edit', this.store.i18n.section_edit(), this.store.imgixBaseUrl(), 'edit'));
      if (offersImageUpload(section, this.articleBlocksGate.open())) {
        actionSheetOptions.buttons.push(createActionSheetButton('section.image.upload', this.store.i18n.upload_image(), this.store.imgixBaseUrl(), 'upload'));
      }
      // a Versand is for those who may send one (mailJobs: privileged or memberAdmin)
      if (section.type === 'article' && (this.hasRole('privileged') || this.hasRole('memberAdmin'))) {
        actionSheetOptions.buttons.push(createActionSheetButton('section.send', this.store.i18n.section_send(), this.store.imgixBaseUrl(), 'send'));
      }
      if (section.type === 'button') {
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
  private async executeActions(actionSheetOptions: ActionSheetOptions, section: SectionModel): Promise<void> {
    if (actionSheetOptions.buttons.length > 0) {
      const actionSheet = await this.actionSheetController.create(actionSheetOptions);
      await actionSheet.present();
      const { data } = await actionSheet.onDidDismiss();
      if (!data) return;
      switch (data.action) {
        case 'page.removesection':    await this.store.removeSectionById(section.okey);             break;
        case 'section.edit':          await this.sectionStore.edit(section, false, this.page()?.okey);                  break;
        case 'section.send':          await this.sectionStore.send(section);                            break;
        case 'section.image.upload':  await this.sectionStore.uploadImage(section as ArticleSection);   break;
        case 'section.file.upload':   await this.sectionStore.uploadFile(section as ButtonSection);     break;
      }
    }
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.store.currentUser());
  }

  /**
   * Get nested sections for a given section (only relevant for accordion sections).
   * Returns an array of SectionModel objects that should be rendered inside accordion items.
   * Note: Uses item.key as the section reference (sectionId is optional and may not be populated).
   * 
   * For regular users, only show published sections.
   * For contentAdmin users, show all sections regardless of state.
   */
  protected getNestedSections(section: SectionModel): SectionModel[] {
    if (section.type !== 'accordion') return [];
    const accordion = section as AccordionSection;
    const sectionIds = accordion.properties.items
      .map(item => item.key)
      .filter(id => id !== undefined) as string[];
    
    const nestedSections = this.store.pageSections().filter(s => sectionIds.includes(s.okey));
    
    // ContentAdmin and group admins see all nested sections
    if (this.isEditable()) return nestedSections;
    
    // Regular users only see published nested sections
    return nestedSections.filter(s => s.state === 'published');
  }

  /**
   * Get accordion items from an accordion section.
   * Each item contains a sectionId that references a section to be rendered inside that accordion item.
   */
  protected getAccordionItems(section: SectionModel) {
    if (section.type !== 'accordion') return [];
    return (section as AccordionSection).properties.items;
  }

  /**
   * Parses a col size config string (e.g. "6,4,3") and returns an object for attribute binding.
   * { size: 6, sizeMd: 4, sizeLg: 3 }
   */
  /** the section's width per screen size as css variables of its grid cell (reader view) */
  protected widthStyle(section: SectionModel): Record<string, string> {
    const w = parseSectionWidths(section.colSize);
    return { '--w-sm': `${w.sm}`, '--w-md': `${w.md}`, '--w-lg': `${w.lg}` };
  }

  protected getColSizes(colSizeConfig: string): { size?: number, sizeMd?: number, sizeLg?: number } {
    return getColSizes(colSizeConfig);
  }
}