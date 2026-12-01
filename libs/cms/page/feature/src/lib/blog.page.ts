import { Component, computed, DestroyRef, effect, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Meta } from '@angular/platform-browser';
import { ActivatedRoute } from '@angular/router';
import { AsyncPipe } from '@angular/common';
import { ActionSheetController, ActionSheetOptions, IonButton, IonButtons, IonChip, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonMenuButton, IonPopover, IonTitle, IonToolbar } from '@ionic/angular';
import { ArticleSection, BlogLayoutType, ButtonSection, RoleName, SectionModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { TranslatePipe } from '@okr/shared-i18n';
import { createActionSheetButton, createActionSheetOptions, error } from '@okr/shared-util-angular';
import { hasRole, replaceSubstring, contextMenuId } from '@okr/shared-util-core';

import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { ArticleBlocksGate } from '@okr/cms-section-data-access';
import { SectionStore } from '@okr/cms-section-feature';
import { ARTICLE_AS_NEWS, offersImageUpload } from '@okr/cms-section-util';

import { PageStore } from './page.store';
import { CONTENT_PAGE_ONLY_MENU_ITEMS } from './page-menu';
import { scrollToFragment } from './fragment-scroll';
import { BlogMinimal } from './blog-minimal';
import { BlogGrid } from './blog-grid';
import { BlogClassic } from './blog-classic';
import { BlogMagazine } from './blog-magazine';
import { BlogBento } from './blog-bento';
import { BlogStream } from './blog-stream';

@Component({
  selector: 'okr-blog-page',
  standalone: true,
  // its articles are news: the date stands under the title instead of the subtitle
  providers: [{ provide: ARTICLE_AS_NEWS, useValue: true }],
  imports: [
    SvgIconPipe, TranslatePipe, AsyncPipe,
    Menu,
    BlogMinimal, BlogGrid, BlogClassic, BlogMagazine, BlogBento, BlogStream,
    IonHeader, IonToolbar, IonButtons, IonButton, IonIcon, IonTitle, IonMenuButton, IonContent,
    IonItem, IonLabel, IonPopover, IonChip
  ],
  styles: [`
    :host { display: flex; flex-direction: column; height: 100%; width: 100%; }
    /* opaque (the theme does not set --ion-background-color) and on its own layer: WebKit paints the
       article image carousel (a scroll container) over a sticky bar otherwise */
    .filter-bar {
      position: sticky; top: 0; z-index: 100; transform: translateZ(0);
      background: var(--ion-background-color, #fff);
      border-bottom: 1px solid var(--ion-color-step-150, #e5e7eb);
    }
    /* compact chips: four short tags fit one row on a phone, more wrap */
    .chips { display: flex; flex-wrap: wrap; gap: 6px; padding: 8px; }
    .chips ion-chip { margin: 0; height: 28px; font-size: 0.875rem; --padding-start: 10px; --padding-end: 10px; }

    @media print {
      @page { size: A4; margin: 15mm; }
      html, body, ion-app, ion-router-outlet { height: auto !important; overflow: visible !important; }
      ion-content {
        --offset-bottom: 0px !important; --overflow: visible !important;
        overflow: visible !important; contain: none !important;
      }
      .print-content {
        display: block !important; width: 210mm; min-height: 297mm;
        padding: 15mm; box-sizing: border-box;
        page-break-after: always; overflow: visible !important; position: relative !important;
      }
      .print-content > * { break-inside: avoid; page-break-inside: avoid; }
      ion-header, ion-footer, ion-toolbar, .print-btn, .no-print { display: none !important; }
    }
  `],
  template: `
    @if(showMenu()) {
      <ion-header>
        <ion-toolbar [color]="color()" id="bkheader">
          <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
          <ion-title>{{ store.page()?.name }}</ion-title>
          @if (hasRole('contentAdmin')) {
            <ion-buttons slot="end">
              @if(editMode()) {
                <ion-button (click)="store.showCmsHelp()" [attr.aria-label]="store.i18n.cms_help_button()" [title]="store.i18n.cms_help_button()">
                  <ion-icon slot="icon-only" src="{{'info-circle' | svgIcon }}" />
                </ion-button>
              }
              @if (contextMenuName(); as contextMenuName) {
                @if (menuItemsStore.canOpen(contextMenuName)) {
                  <ion-button id="{{ popupId }}">
                    <ion-icon slot="icon-only" src="{{'ellipsis-vertical' | svgIcon }}" />
                  </ion-button>
                  <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true" (ionPopoverDidDismiss)="onPopoverDismiss($event)">
                    <ng-template>
                      <ion-content>
                        <okr-menu [menuName]="contextMenuName" [excludeNames]="hiddenMenuItems" [toggleStates]="{ toggleEditMode: editMode() }" />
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
      @if (isEmptyPage()) {
        <ion-item lines="none">
          <ion-label class="ion-text-wrap">
            {{ hasRole('contentAdmin') ? store.i18n.empty() : store.i18n.empty_readonly() }}
          </ion-label>
        </ion-item>
        @if (hasRole('contentAdmin')) {
          <ion-item lines="none">
            <ion-button (click)="addSection()">
              <ion-icon slot="start" src="{{'add-circle' | svgIcon }}" />
              {{ store.i18n.add_label() }}
            </ion-button>
          </ion-item>
        }
      } @else {
        <!-- tag filter: only when at least one article carries a tag -->
        @if (allTags().length > 0) {
          <div class="filter-bar no-print">
            <div class="chips">
              <ion-chip [color]="selectedTag() === '' ? 'primary' : 'medium'" (click)="selectedTag.set('')">
                <ion-label>{{ store.i18n.blog_filter_all() }}</ion-label>
              </ion-chip>
              @for (tag of allTags(); track tag) {
                <ion-chip [color]="selectedTag() === tag ? 'primary' : 'medium'" (click)="selectedTag.set(tag)">
                  <ion-label>{{ tag | translate | async }}</ion-label>
                </ion-chip>
              }
            </div>
          </div>
        }
        <div class="print-content" #printRoot>
          @switch (blogType()) {
            @case ('grid') {
              <okr-blog-grid [sections]="filteredSections()" [currentUser]="store.currentUser()" [editMode]="editMode()" (sectionClick)="showActions($event)" />
            }
            @case ('classic') {
              <okr-blog-classic [sections]="filteredSections()" [currentUser]="store.currentUser()" [editMode]="editMode()" (sectionClick)="showActions($event)" />
            }
            @case ('magazine') {
              <okr-blog-magazine [sections]="filteredSections()" [currentUser]="store.currentUser()" [editMode]="editMode()" (sectionClick)="showActions($event)" />
            }
            @case ('bento') {
              <okr-blog-bento [sections]="filteredSections()" [currentUser]="store.currentUser()" [editMode]="editMode()" (sectionClick)="showActions($event)" />
            }
            @case ('stream') {
              <okr-blog-stream [sections]="filteredSections()" [currentUser]="store.currentUser()" [editMode]="editMode()" (sectionClick)="showActions($event)" />
            }
            @default {
              <okr-blog-minimal [sections]="filteredSections()" [currentUser]="store.currentUser()" [editMode]="editMode()" (sectionClick)="showActions($event)" />
            }
          }
        </div>
      }
    </ion-content>
  `
})
export class BlogPage {
  protected readonly menuItemsStore = inject(MenuItemsStore);
  protected store = inject(PageStore);
  private sectionStore = inject(SectionStore);
  private readonly articleBlocksGate = inject(ArticleBlocksGate);
  private readonly meta = inject(Meta);
  private actionSheetController = inject(ActionSheetController);
  private route = inject(ActivatedRoute);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private ionContent = viewChild(IonContent);
  private printRoot = viewChild('printRoot', { read: ElementRef });
  private routeFragment = toSignal(this.route.fragment);
  private scrolledFragment = '';
  private cancelFragmentScroll?: () => void;

  public contextMenuName = input<string>();
  /** `files-add` / `advent-preview` belong to the content page only; this page handles neither. */
  protected readonly hiddenMenuItems = [...CONTENT_PAGE_ONLY_MENU_ITEMS];
  public color = input('secondary');
  public showMenu = input(true);

  protected tenantId = computed(() => this.store.tenantId());
  protected readonly popupId = contextMenuId('c_blogpage');
  protected editMode = signal(false);
  protected sections = computed(() => this.store.pageSections().filter(s => s.state === 'published' || this.hasRole('contentAdmin')));
  protected isEmptyPage = computed(() => this.sections().length === 0);
  protected selectedTag = signal('');
  /** the tags the articles carry, in the order of the tenant's section tag definition */
  protected allTags = computed(() => {
    const present = new Set(this.sections().flatMap(s => splitTags(s.tags)));
    const order = splitTags(this.store.appStore.getTags('section'));
    const rank = (t: string) => order.includes(t) ? order.indexOf(t) : order.length;
    return [...present].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  });
  protected filteredSections = computed(() => {
    const tag = this.selectedTag();
    return tag ? this.sections().filter(s => splitTags(s.tags).includes(tag)) : this.sections();
  });
  protected blogType = computed(() => (this.store.page()?.blogType ?? 'minimal') as BlogLayoutType);

  constructor() {
    effect(() => {
      const meta = this.store.meta();
      if (meta) this.meta.addTags(meta);
    });
    // Jump to the article named in the url fragment (dashboard news → «#<articleKey>»), once per
    // fragment: a live update of the sections must not yank the reader back afterwards.
    effect(() => {
      const fragment = this.routeFragment();
      if (!fragment || this.sections().length === 0 || fragment === this.scrolledFragment) return;
      this.scrolledFragment = fragment;
      this.cancelFragmentScroll?.();
      const host = this.host.nativeElement;
      this.cancelFragmentScroll = scrollToFragment(host, () => this.ionContent(), fragment, {
        stickyOffset: () => {
          const filterBar = host.querySelector<HTMLElement>('.filter-bar');
          return filterBar ? filterBar.offsetHeight + 70 : 0;
        }
      });
    });
    inject(DestroyRef).onDestroy(() => this.cancelFragmentScroll?.());
  }

  /** Switches edit mode. The gate decides whether «Bild hochladen» is offered (spec 1.175 §7.6). */
  protected toggleEditMode(): void {
    this.editMode.update(value => !value);
    if (this.editMode()) void this.articleBlocksGate.load();
  }

  public async onPopoverDismiss($event: CustomEvent): Promise<void> {
    if (!$event.detail.data) return; // dismissed without choosing an item (backdrop/escape) — not an error
    switch ($event.detail.data) {
      case 'toggleEditMode':  this.toggleEditMode(); break;
      case 'editPage': {
        const page = this.store.page();
        if (page) await this.store.edit(page, false);
        break;
      }
      case 'sortSections':  await this.store.sortSections(); break;
      case 'selectSection': await this.store.selectSection(); break;
      case 'addSection':    await this.addSection(); break;
      case 'exportRaw':     await this.store.export('raw'); break;
      case 'print':         await this.store.print(this.printRoot()?.nativeElement, this.sections()); break;
      default: error(undefined, `BlogPage.onPopoverDismiss: unknown method ${$event.detail.data}`);
    }
  }

  protected async addSection(): Promise<void> {
    const sectionId = await this.sectionStore.add(false);
    if (sectionId) this.store.addSectionById(sectionId);
  }

  protected async showActions(sectionId: string): Promise<void> {
    if (!this.editMode()) return;
    const id = replaceSubstring(sectionId, '@TID@', this.tenantId());
    const section = this.sectionStore.sections()?.find(s => s.okey === id);
    if (!section) return;
    this.sectionStore.setSectionId(id);

    const actionSheetOptions = createActionSheetOptions(this.store.i18n.as_title());
    this.addActionSheetButtons(actionSheetOptions, section);
    await this.executeActions(actionSheetOptions, section);
  }

  private addActionSheetButtons(actionSheetOptions: ActionSheetOptions, section: SectionModel): void {
    if (hasRole('contentAdmin', this.store.appStore.currentUser())) {
      actionSheetOptions.buttons.push(createActionSheetButton('section.edit', this.store.i18n.section_edit(), this.store.imgixBaseUrl(), 'edit'));
      if (offersImageUpload(section, this.articleBlocksGate.open())) {
        actionSheetOptions.buttons.push(createActionSheetButton('section.image.upload', this.store.i18n.upload_image(), this.store.imgixBaseUrl(), 'upload'));
      }
      // a Versand is for those who may send one (mailJobs: privileged or memberAdmin)
      const user = this.store.appStore.currentUser();
      if (section.type === 'article' && (hasRole('privileged', user) || hasRole('memberAdmin', user))) {
        actionSheetOptions.buttons.push(createActionSheetButton('section.send', this.store.i18n.section_send(), this.store.imgixBaseUrl(), 'send'));
      }
      if (section.type === 'button') {
        actionSheetOptions.buttons.push(createActionSheetButton('section.file.upload', this.store.i18n.upload_file(), this.store.imgixBaseUrl(), 'upload'));
      }
      actionSheetOptions.buttons.push(createActionSheetButton('page.removesection', this.store.i18n.section_remove(), this.store.imgixBaseUrl(), 'trash'));
      actionSheetOptions.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.store.imgixBaseUrl(), 'cancel'));
    }
  }

  private async executeActions(actionSheetOptions: ActionSheetOptions, section: SectionModel): Promise<void> {
    if (actionSheetOptions.buttons.length > 0) {
      const actionSheet = await this.actionSheetController.create(actionSheetOptions);
      await actionSheet.present();
      const { data } = await actionSheet.onDidDismiss();
      if (!data) return;
      switch (data.action) {
        case 'page.removesection': await this.store.removeSectionById(section.okey); break;
        case 'section.edit':       await this.sectionStore.edit(this.sectionStore.section(), false); break;
        case 'section.send':       await this.sectionStore.send(section); break;
        case 'section.image.upload': await this.sectionStore.uploadImage(this.sectionStore.section() as ArticleSection); break;
        case 'section.file.upload':  await this.sectionStore.uploadFile(this.sectionStore.section() as ButtonSection); break;
      }
    }
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.store.currentUser());
  }
}

function splitTags(tags?: string): string[] {
  return (tags ?? '').split(',').map(t => t.trim()).filter(Boolean);
}
