import { AsyncPipe } from '@angular/common';
import { Component, computed, inject, input, output, Signal } from '@angular/core';
import { Router } from '@angular/router';
import { ActionSheetController, IonButton, IonChip, IonIcon, IonLabel, IonToggle } from '@ionic/angular';

import { MenuItemModel, PageModel, SectionModel, WebsiteNode } from '@okr/shared-models';
import { AppStore } from '@okr/shared-feature';
import { TranslatePipe } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { error } from '@okr/shared-util-angular';
import { fill, getCategoryIcon, getItemLabel } from '@okr/shared-util-core';
import { canSwitchMenuItem, resolveMenuUrl } from '@okr/cms-menu-util';
import { MenuItemsStore, MenuStore } from '@okr/cms-menu-feature';
import { extractContextMenuName, extractPageId, MenuGraphStore, PageStore } from '@okr/cms-page-feature';
import { SectionStore } from '@okr/cms-section-feature';
import { classifyMenuOwnership, FEATURE_BLOCKS, MenuOwnership } from '@okr/tenant-util';
import { AppSitemapRow, findNode, rowIcon, SitemapTarget, webIcon, WebSitemapRow, websiteUrl } from '@okr/cms-website-util';

import { HOME_NODE_ID, WebsiteSitemapStore } from './website-sitemap.store';
import { showWebsiteNodeActions } from './website-nav-tree';
import { SitemapAppLabel } from './sitemap-tree';

type DetailRow = AppSitemapRow | WebSitemapRow;

/** One section of the page behind the selected entry, ready to render. */
interface SectionLine {
  section: SectionModel;
  name: string;
  icon: string;
  typeLabelKey: string;
}

function isAppRow(row: DetailRow): row is AppSitemapRow {
  return 'item' in row;
}

/**
 * The detail view of the sitemap entry selected in `SitemapTree` (spec 1.201 §6): head, type and ownership
 * chips, facts, actions, and for a page entry the page, its sections and its context menu (app) or its drafts
 * (website). Without a selection it shows a short hint.
 * Reads pages, sections and menus through `MenuGraphStore` (no query of its own); the host provides
 * `MenuGraphStore` and `WebsiteSitemapStore`. The same component serves the side panel and the phone sheet:
 * `navigated` fires after «Seite anzeigen» so a sheet can close itself.
 */
@Component({
  selector: 'okr-sitemap-detail',
  standalone: true,
  imports: [AsyncPipe, TranslatePipe, SvgIconPipe, IonButton, IonIcon, IonChip, IonLabel, IonToggle, SitemapAppLabel],
  styles: [`
    :host { display: block; padding: 12px 16px; }
    .hint { color: var(--ion-color-medium); padding: 16px 0; }
    .head { display: flex; align-items: center; gap: 10px; }
    .head-icon { font-size: 1.6rem; flex: none; }
    .head-text { display: flex; flex-direction: column; min-width: 0; }
    .head-label { font-size: 1.1rem; font-weight: 600; }
    .key { font-size: 0.75rem; color: var(--ion-color-medium); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .chips { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 8px; }
    .chips ion-chip { margin: 0; height: 26px; font-size: 0.8rem; }
    .facts { margin-top: 8px; font-size: 0.9rem; line-height: 1.6; }
    .fact-label { color: var(--ion-color-medium); }
    .url { word-break: break-all; }
    .actions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 8px; }
    .warning { display: flex; align-items: center; gap: 6px; margin-top: 12px; color: var(--ion-color-warning-shade); }
    .h {
      margin-top: 16px; font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.04em;
      color: var(--ion-color-medium);
    }
    .line { display: flex; align-items: center; gap: 8px; min-height: 36px; }
    .line.clickable { cursor: pointer; }
    .line.clickable:hover { background: var(--ion-color-light); }
    .line ion-icon { flex: none; }
    .line-text { flex: 1; min-width: 0; }
    .line-type { color: var(--ion-color-medium); }
    .active-toggle { margin-top: 8px; }
    .muted { color: var(--ion-color-medium); }
  `],
  template: `
    @let item = appItem();
    @let node = webNode();
    @if (item) {
      <div class="head">
        <ion-icon class="head-icon" src="{{ icon() | svgIcon }}" />
        <div class="head-text">
          <span class="key">{{ item.name }}</span>
          <span class="head-label"><okr-sitemap-app-label [item]="item" /></span>
        </div>
      </div>

      <div class="chips">
        <ion-chip [outline]="true"><ion-label>{{ appTypeLabel() }}</ion-label></ion-chip>
        @if (ownership(); as own) {
          @if (own.kind === 'catalogue-shared') {
            <ion-chip [outline]="true" color="medium">
              <ion-icon src="{{ 'lock-closed' | svgIcon }}" />
              <ion-label>{{ i18n.detail_own_catalogue() }}</ion-label>
            </ion-chip>
          } @else if (own.kind === 'catalogue-forked') {
            <ion-chip [outline]="true" color="warning">
              <ion-icon src="{{ 'copy' | svgIcon }}" />
              <ion-label>{{ i18n.detail_own_forked() }}</ion-label>
            </ion-chip>
          }
        }
      </div>

      <div class="facts">
        @if (item.url) {
          <div><span class="fact-label">{{ i18n.detail_url() }}: </span><span class="url">{{ item.url }}</span></div>
        }
        @if (roleLabel()) {
          <div><span class="fact-label">{{ i18n.detail_visible_for() }}: </span>{{ roleLabel() }}</div>
        }
        @if (ownerBlocks()) {
          <div><span class="fact-label">{{ i18n.detail_blocks() }}: </span>{{ ownerBlocks() }}</div>
        }
        @if (item.action === 'sub') {
          <div>{{ childCountText() }}</div>
        }
      </div>

      @if (websiteStore.canEdit() && hasAppSwitch()) {
        <ion-toggle class="active-toggle" [checked]="item.isDisabled !== true"
          (ionChange)="onAppActive($event, item)">{{ i18n.detail_active() }}</ion-toggle>
      }

      <div class="actions">
        @if (websiteStore.canEdit()) {
          <ion-button size="small" fill="outline" (click)="editMenuItem(item)">
            <ion-icon slot="start" src="{{ 'edit' | svgIcon }}" />
            {{ i18n.action_edit() }}
          </ion-button>
        }
        @if ((item.action === 'navigate' || item.action === 'browse') && item.url) {
          <ion-button size="small" fill="outline" (click)="showTarget(item)">
            <ion-icon slot="start" src="{{ 'eye-on' | svgIcon }}" />
            {{ i18n.action_view_page() }}
          </ion-button>
        }
      </div>

      @if (pageMissing()) {
        <div class="warning">
          <ion-icon src="{{ 'warning' | svgIcon }}" />
          <span>{{ i18n.detail_page_missing() }}</span>
        </div>
      }

      @if (page(); as p) {
        <div class="h">{{ i18n.detail_page() }}</div>
        <div class="line">
          <ion-icon src="{{ 'document' | svgIcon }}" />
          <span class="line-text">{{ p.name }} <span class="line-type">· {{ pageTypeLabelKey() | translate | async }}</span></span>
          @if (websiteStore.canEdit()) {
            <ion-button size="small" fill="clear" (click)="editPage(p)">{{ i18n.action_edit() }}</ion-button>
          }
        </div>
      }
    } @else if (node) {
      <div class="head">
        <ion-icon class="head-icon" src="{{ icon() | svgIcon }}" />
        <div class="head-text">
          <span class="key">{{ webUrl() }}</span>
          <span class="head-label">{{ node.label }}</span>
        </div>
      </div>

      <div class="chips">
        <ion-chip [outline]="true"><ion-label>{{ webTypeLabel() }}</ion-label></ion-chip>
        @if (node.isArchived) {
          <ion-chip [outline]="true" color="medium"><ion-label>{{ i18n.row_archived() }}</ion-label></ion-chip>
        }
      </div>

      @if (websiteStore.canEdit() && !node.isArchived && hasWebSwitch()) {
        <ion-toggle class="active-toggle" [checked]="node.hidden !== true"
          (ionChange)="onWebActive($event, node)">{{ i18n.detail_active() }}</ion-toggle>
      }

      @if (websiteStore.canEdit() && !node.isArchived) {
        <div class="actions">
          <ion-button size="small" fill="outline" (click)="showWebActions(node)">
            <ion-icon slot="start" src="{{ 'ellipsis-vertical' | svgIcon }}" />
            {{ i18n.as_title() }}
          </ion-button>
        </div>
      }
    } @else {
      <div class="hint">{{ i18n.detail_empty() }}</div>
    }

    @if (page()) {
      <div class="h">{{ i18n.detail_sections() }}</div>
      @for (line of sections(); track line.section.okey) {
        <div class="line" [class.clickable]="websiteStore.canEdit()" (click)="editSection(line.section)">
          <ion-icon src="{{ line.icon | svgIcon }}" />
          <span class="line-text">
            @if (line.typeLabelKey) { <span class="line-type">{{ line.typeLabelKey | translate | async }}</span> }
            {{ line.name }}
          </span>
        </div>
      } @empty {
        <div class="muted">{{ i18n.detail_no_sections() }}</div>
      }
    }

    @if (contextMenuName(); as ctxName) {
      <div class="h">{{ i18n.detail_context_menu() }}</div>
      <div class="line">
        <ion-icon src="{{ 'ellipsis-vertical' | svgIcon }}" />
        <span class="line-text">{{ ctxName }}</span>
      </div>
      @for (entry of contextEntries(); track entry.okey) {
        <div class="line" [style.padding-left.px]="24">
          <ion-icon src="{{ rowIcon(entry) | svgIcon }}" />
          <span class="line-text"><okr-sitemap-app-label [item]="entry" /></span>
        </div>
      }
    }

    @if (draftsText(); as drafts) {
      <div class="h">{{ i18n.detail_drafts() }}</div>
      <div>{{ drafts }}</div>
    }
  `,
})
export class SitemapDetail {
  protected readonly websiteStore = inject(WebsiteSitemapStore);
  private readonly graphStore = inject(MenuGraphStore);
  private readonly menuItemsStore = inject(MenuItemsStore);
  private readonly menuStore = inject(MenuStore);
  private readonly pageStore = inject(PageStore);
  private readonly sectionStore = inject(SectionStore);
  private readonly appStore = inject(AppStore);
  private readonly router = inject(Router);
  private readonly actionSheetController = inject(ActionSheetController);

  protected readonly i18n = this.websiteStore.i18n;
  protected readonly rowIcon = rowIcon;

  // inputs
  /** the row selected in the tree; null = nothing selected */
  public readonly row = input<DetailRow | null>(null);
  public readonly target = input<SitemapTarget>('app');

  // outputs
  /** «Seite anzeigen» left the sitemap (a sheet host closes itself) */
  public readonly navigated = output<void>();

  /******************************* the selected entry *************************************** */
  /** the menu document of an app row, re-read from the live list so an edit shows at once */
  protected readonly appItem = computed<MenuItemModel | undefined>(() => {
    const row = this.row();
    if (!row || this.target() !== 'app' || !isAppRow(row)) return undefined;
    // by name, not okey: a fork (`<name>_<tenantId>`) keeps the name but gets a new okey
    return (this.menuItemsStore.menuItems() ?? []).find(i => i.name === row.item.name) ?? row.item;
  });

  /** the node of a website row, re-read from the live navigation */
  protected readonly webNode = computed<WebsiteNode | undefined>(() => {
    const row = this.row();
    if (!row || this.target() !== 'web' || isAppRow(row)) return undefined;
    if (row.node.id === HOME_NODE_ID) return this.websiteStore.homeNode() ?? row.node;
    return findNode(this.websiteStore.nav(), row.node.id) ?? row.node;
  });

  protected readonly icon = computed(() => {
    const item = this.appItem();
    if (item) return rowIcon(item);
    const node = this.webNode();
    return node ? webIcon(node) : '';
  });

  protected readonly webUrl = computed(() => {
    const node = this.webNode();
    return node ? websiteUrl(node) : '';
  });

  /******************************* app: type, ownership, facts *************************************** */
  protected readonly appTypeLabel = computed(() => {
    switch (this.appItem()?.action) {
      case 'main':
      case 'context': return this.i18n.detail_type_menu();
      case 'sub': return this.i18n.detail_type_sub();
      case 'navigate': return this.i18n.detail_type_navigate();
      case 'browse': return this.i18n.detail_type_browse();
      case 'divider': return this.i18n.detail_type_divider();
      default: return this.i18n.detail_type_action();
    }
  });

  protected readonly ownership = computed<MenuOwnership | undefined>(() => {
    const item = this.appItem();
    return item ? classifyMenuOwnership(item, this.appStore.tenantId(), FEATURE_BLOCKS) : undefined;
  });

  /** the feature blocks that declare a catalogue-owned entry */
  protected readonly ownerBlocks = computed(() => {
    const own = this.ownership();
    return own && own.kind !== 'tenant-owned' ? own.owners.join(', ') : '';
  });

  /**
   * The role needed to see the entry, in plain words. The roles category only labels roles with their key,
   * so the sitemap brings its own labels; a role without one is not shown rather than shown as a raw key.
   */
  protected readonly roleLabel = computed(() => {
    const role = this.appItem()?.roleNeeded;
    if (!role) return '';
    const label = (this.i18n as Partial<Record<string, Signal<string>>>)[`detail_role_${role}`];
    return label?.() ?? '';
  });

  protected readonly childCountText = computed(() => {
    const count = this.appItem()?.menuItems?.length ?? 0;
    return count === 1 ? this.i18n.detail_children_one() : fill(this.i18n.detail_children(), { count });
  });

  /** the navigate url with its tokens (@TID@ …) resolved, as the live menu would follow it */
  private readonly resolvedUrl = computed(() => {
    const item = this.appItem();
    if (item?.action !== 'navigate' || !item.url) return '';
    return resolveMenuUrl(item.url, this.menuStore.urlTokenContext());
  });

  /** the page id a navigate url names (undefined for routes that are no CMS page) */
  private readonly appPageId = computed(() => extractPageId(this.resolvedUrl()));

  /******************************* page, sections, context menu *************************************** */
  protected readonly page = computed<PageModel | undefined>(() => {
    const pageKey = this.appPageId() ?? this.webNode()?.pageKey;
    if (!pageKey) return undefined;
    return this.graphStore.allPages().find(p => p.okey === pageKey);
  });

  /** a navigate url names a page that does not exist (the old graph's main diagnostic) */
  protected readonly pageMissing = computed(() =>
    !!this.appPageId() && !this.graphStore.isLoading() && !this.page());

  protected readonly pageTypeLabelKey = computed(() => {
    const page = this.page();
    return page ? getItemLabel(this.appStore.getCategory('page_type'), page.type) : '';
  });

  protected readonly sections = computed<SectionLine[]>(() => {
    const page = this.page();
    if (!page) return [];
    const byKey = new Map(this.graphStore.allSections().map(s => [s.okey, s]));
    const sectionTypes = this.appStore.getCategory('section_type');
    return (page.sections ?? [])
      .map(key => byKey.get(key))
      .filter((s): s is SectionModel => !!s && !s.isArchived)
      .map(s => ({
        section: s,
        name: s.name || s.title || s.okey,
        icon: getCategoryIcon(sectionTypes, s.type) || 'document',
        typeLabelKey: getItemLabel(sectionTypes, s.type),
      }));
  });

  protected readonly contextMenuName = computed(() =>
    this.page() ? extractContextMenuName(this.resolvedUrl()) ?? '' : '');

  protected readonly contextEntries = computed<MenuItemModel[]>(() => {
    const name = this.contextMenuName();
    if (!name) return [];
    const items = this.graphStore.allMenuItems();
    const ctx = items.find(i => i.name === name);
    return (ctx?.menuItems ?? [])
      .map(key => items.find(i => i.okey === key) ?? items.find(i => i.name === key))
      .filter((i): i is MenuItemModel => !!i);
  });

  /******************************* website *************************************** */
  protected readonly webTypeLabel = computed(() => {
    const node = this.webNode();
    if (!node) return '';
    if (node.id === HOME_NODE_ID) return this.i18n.sitemap_home();
    switch (node.type) {
      case 'menu': return this.i18n.type_menu();
      case 'page': return this.i18n.type_page();
      default: return this.i18n.type_link();
    }
  });

  /** the main menu root has no switch */
  protected readonly hasAppSwitch = computed(() => {
    const item = this.appItem();
    return !!item && canSwitchMenuItem(item, this.appStore.tenantId());
  });

  /** the home node and the «Mitgliederbereich» button link have no switch */
  protected readonly hasWebSwitch = computed(() => {
    const node = this.webNode();
    return !!node && node.id !== HOME_NODE_ID && !(node.type === 'link' && node.style === 'button');
  });

  /** «n Sektionen im Entwurf» for a website page; '' without drafts */
  protected readonly draftsText = computed(() => {
    const pageKey = this.webNode()?.pageKey;
    const count = pageKey ? this.websiteStore.draftsByPage().get(pageKey) ?? 0 : 0;
    if (count === 0) return '';
    return count === 1 ? this.i18n.row_drafts_one() : fill(this.i18n.row_drafts(), { count });
  });

  /******************************* actions *************************************** */
  protected async editMenuItem(item: MenuItemModel): Promise<void> {
    await this.menuStore.edit(item, false);
  }

  /** Switch «Aktiv» of an app entry; a refused (cancelled) change puts the toggle back. */
  protected async onAppActive(ev: Event, item: MenuItemModel): Promise<void> {
    const toggle = ev.target as HTMLIonToggleElement;
    const disabled = !toggle.checked;
    if (disabled === (item.isDisabled === true)) return; // echo of the [checked] binding
    try {
      if (await this.menuStore.setDisabled(item, disabled)) return;
    } catch (e) {
      error(undefined, `SitemapDetail.onAppActive: ${String(e)}`);
    }
    toggle.checked = !toggle.checked;
  }

  /** Switch «Aktiv» of a website entry (the draft; live after the next publish). */
  protected async onWebActive(ev: Event, node: WebsiteNode): Promise<void> {
    const toggle = ev.target as HTMLIonToggleElement;
    const hidden = !toggle.checked;
    if (hidden === (node.hidden === true)) return;
    try {
      if (await this.websiteStore.setHidden(node, hidden)) return;
    } catch (e) {
      error(undefined, `SitemapDetail.onWebActive: ${String(e)}`);
    }
    toggle.checked = !toggle.checked;
  }

  /** «Seite anzeigen»: navigate rows route inside the app, browse rows open the url (tokens resolved). */
  protected async showTarget(item: MenuItemModel): Promise<void> {
    try {
      await this.menuStore.selectMenuItem(this.router, item);
      this.navigated.emit();
    } catch (e) {
      error(undefined, `SitemapDetail.showTarget: ${String(e)}`);
    }
  }

  protected async editPage(page: PageModel): Promise<void> {
    await this.pageStore.edit(page, false);
  }

  protected async editSection(section: SectionModel): Promise<void> {
    if (!this.websiteStore.canEdit()) return;
    this.sectionStore.setSectionId(section.okey);
    await this.sectionStore.edit(section, false);
  }

  protected async showWebActions(node: WebsiteNode): Promise<void> {
    await showWebsiteNodeActions(this.websiteStore, this.actionSheetController, node);
  }
}
