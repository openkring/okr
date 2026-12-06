import { isPlatformBrowser } from '@angular/common';
import {
  Component, computed, DestroyRef, effect, inject, Injector, input, linkedSignal, PLATFORM_ID, signal, untracked, viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import {
  ActionSheetController, IonButton, IonButtons, IonContent, IonIcon, IonLabel, IonPopover, IonSegment,
  IonSegmentButton, ModalController, ToastController,
} from '@ionic/angular';

import { AppStore } from '@okr/shared-feature';
import { SvgIconPipe } from '@okr/shared-pipes';
import { Header, Spinner } from '@okr/shared-ui';
import { error, showToast } from '@okr/shared-util-angular';
import { contextMenuId } from '@okr/shared-util-core';
import { Menu, MenuItemsStore, MenuStore } from '@okr/cms-menu-feature';
import { HostingDomains, MenuGraphStore } from '@okr/cms-page-feature';
import { AppSitemapRow, SitemapTarget, WebSitemapRow, resolveSitemapTarget } from '@okr/cms-website-util';

import { WebsiteSitemapStore } from './website-sitemap.store';
import { showWebsiteTopActions } from './website-nav-tree';
import { WebsitePublishBar } from './website-publish-bar';
import { SitemapTree } from './sitemap-tree';
import { SitemapDetail } from './sitemap-detail';

const DEFAULT_CONTEXT_MENU = 'c-sitemap';
/** Ionic `lg`: from here the detail view sits beside the tree; below it opens as a sheet (spec 1.201 §4) */
const WIDE_MEDIA_QUERY = '(min-width: 992px)';

type SitemapRow = AppSitemapRow | WebSitemapRow;

/**
 * One sitemap for the app and the website (spec 1.185 §6, reworked by 1.201), on `/private/sitemap[/:target]`.
 *  - the segment chooses the target (App · Website); it only shows when the tenant has a website
 *    (`websites/{tenantId}`, one site per tenant). The publish bar sits beside it on the Website tab only.
 *  - `SitemapTree`: the menu or the website navigation as accordions, moved by drag and drop across the tree;
 *    «alle auf · alle zu» open or close every submenu
 *  - `SitemapDetail`: everything about the selected entry — beside the tree on wide screens, as a sheet from
 *    below on narrow ones
 *  - one «…» menu (`c-sitemap`): add, export raw / xml, and publish / rollback for the website
 */
@Component({
  selector: 'okr-sitemap',
  standalone: true,
  imports: [
    SvgIconPipe, Header, Spinner, Menu, HostingDomains, WebsitePublishBar, SitemapTree, SitemapDetail,
    IonContent, IonButtons, IonButton, IonIcon, IonPopover, IonSegment, IonSegmentButton, IonLabel,
  ],
  providers: [WebsiteSitemapStore, MenuGraphStore],
  styles: [`
    .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; padding: 8px 16px 0; }
    /* the segment keeps room for both labels; the publish bar wraps onto its own line when space runs out */
    .controls ion-segment { flex: 1 0 240px; max-width: 400px; }
    .controls okr-website-publish-bar { margin-left: auto; flex: 0 1 auto; }
    .accordions { display: flex; align-items: center; gap: 4px; padding: 0 8px; font-size: 0.85rem; }
    .accordions ion-button { --padding-start: 6px; --padding-end: 6px; text-transform: none; }
    .accordions .sep { color: var(--ion-color-medium); }
    .content { display: block; }
    @media (min-width: 992px) {
      .content { display: grid; grid-template-columns: 1fr 360px; align-items: start; }
      .detail { position: sticky; top: 0; border-left: 1px solid var(--ion-color-light-shade); }
    }
  `],
  template: `
    <okr-header [i18n]="{ title: websiteStore.i18n.sitemap_title() }" [showCloseButton]="false"
      [actionIcon]="websiteStore.canEdit() ? 'add' : ''" [actionTitle]="websiteStore.i18n.sitemap_add_top()"
      (actionClicked)="addTop()">
      <ion-buttons okrHeaderEnd slot="end">
        <ion-button (click)="showHelp()">
          <ion-icon slot="icon-only" src="{{ 'info-circle' | svgIcon }}" />
        </ion-button>
        @if (menuItemsStore.canOpen(contextMenuName())) {
          <ion-button id="{{ popupId }}">
            <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
          </ion-button>
          <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true" (ionPopoverDidDismiss)="onPopoverDismiss($event)">
            <ng-template>
              <ion-content>
                <okr-menu [menuName]="contextMenuName()" />
              </ion-content>
            </ng-template>
          </ion-popover>
        }
      </ion-buttons>
    </okr-header>
    <ion-content>
      <okr-hosting-domains [kind]="activeTarget() === 'web' ? 'website' : 'app'" [siteId]="siteId()" />
      <!-- no website yet (the server says so, not while loading): offer to create it; the Website segment
           appears as soon as it exists -->
      @if (activeTarget() === 'app' && websiteStore.isMissing() && websiteStore.canEdit()) {
        <div class="ion-padding ion-text-center">
          <ion-button (click)="websiteStore.createSite()">{{ websiteStore.i18n.sitemap_create_site() }}</ion-button>
        </div>
      }
      <div class="controls">
        @if (hasWebsite()) {
          <ion-segment [value]="activeTarget()" (ionChange)="onTargetChange($event.detail.value)">
            <ion-segment-button value="app">
              <ion-label>{{ websiteStore.i18n.sitemap_target_app() }}</ion-label>
            </ion-segment-button>
            <ion-segment-button value="web">
              <ion-label>{{ websiteStore.i18n.sitemap_target_web() }}</ion-label>
            </ion-segment-button>
          </ion-segment>
        }
        <!-- publishing only concerns the website: never on the App tab -->
        @if (activeTarget() === 'web') {
          <okr-website-publish-bar />
        }
      </div>

      @if (isResolving()) {
        <okr-spinner />
      } @else {
        <div class="accordions">
          <ion-button size="small" fill="clear" (click)="tree()?.openAll()">
            <ion-icon slot="start" src="{{ 'chevron-down' | svgIcon }}" />
            {{ websiteStore.i18n.sitemap_open_all() }}
          </ion-button>
          <span class="sep">·</span>
          <ion-button size="small" fill="clear" (click)="tree()?.closeAll()">
            <ion-icon slot="start" src="{{ 'chevron-forward' | svgIcon }}" />
            {{ websiteStore.i18n.sitemap_close_all() }}
          </ion-button>
        </div>
        <div class="content">
          <okr-sitemap-tree [target]="activeTarget()" [editable]="websiteStore.canEdit()"
            [(selectedId)]="selectedId" (rowSelected)="onRowSelected($event)" />
          @if (isWide()) {
            <okr-sitemap-detail class="detail" [row]="selectedRow()" [target]="activeTarget()" />
          }
        </div>
      }
    </ion-content>
  `,
})
export class Sitemap {
  protected readonly websiteStore = inject(WebsiteSitemapStore);
  protected readonly menuItemsStore = inject(MenuItemsStore);
  private readonly graphStore = inject(MenuGraphStore);
  private readonly menuStore = inject(MenuStore);
  private readonly appStore = inject(AppStore);
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  private readonly modalController = inject(ModalController);
  private readonly toastController = inject(ToastController);
  private readonly actionSheetController = inject(ActionSheetController);

  // inputs (route-bound: an unbound route input arrives as undefined, so the default is restored in the transform)
  /** route param `:target` — 'app' | 'web'; anything else, or 'web' without a website, shows the app */
  public readonly target = input<string>();
  public readonly contextMenuName = input<string, string | undefined>(DEFAULT_CONTEXT_MENU, {
    transform: (v) => v || DEFAULT_CONTEXT_MENU,
  });

  // children
  protected readonly tree = viewChild(SitemapTree);

  // state
  protected readonly popupId = contextMenuId('c_sitemap');
  /** the segment overrides the route param until the route changes it again */
  private readonly selectedTarget = linkedSignal(() => this.target());
  /** wide enough for the detail panel beside the tree */
  protected readonly isWide = signal(false);
  /** the detail sheet of a narrow screen while it is open */
  private sheet?: HTMLIonModalElement;

  // derived
  /** one website per tenant: `websites/{tenantId}` */
  protected readonly siteId = computed(() => this.appStore.tenantId());
  protected readonly hasWebsite = computed(() => !!this.websiteStore.website());
  protected readonly activeTarget = computed<SitemapTarget>(() => resolveSitemapTarget(this.selectedTarget(), this.hasWebsite()));
  /** the website tab was asked for and the site is still loading: wait instead of flashing the app tab */
  protected readonly isResolving = computed(() => this.selectedTarget() === 'web' && this.websiteStore.isLoading());
  /** the selection belongs to one target: switching the tab clears it */
  protected readonly selectedId = linkedSignal<SitemapTarget, string | null>({ source: this.activeTarget, computation: () => null });
  protected readonly selectedRow = linkedSignal<SitemapTarget, SitemapRow | null>({ source: this.activeTarget, computation: () => null });

  constructor() {
    effect(() => this.websiteStore.setSiteId(this.siteId()));
    // The detail view and the exports read pages, sections and menus through the graph store: point it at the
    // active target (and at the website once it has loaded).
    effect(() => {
      const target = this.activeTarget();
      this.websiteStore.website();
      untracked(() => this.setGraphSource(target));
    });
    if (isPlatformBrowser(inject(PLATFORM_ID))) {
      const media = window.matchMedia(WIDE_MEDIA_QUERY);
      this.isWide.set(media.matches);
      const onChange = (e: MediaQueryListEvent) => this.isWide.set(e.matches);
      media.addEventListener('change', onChange);
      inject(DestroyRef).onDestroy(() => media.removeEventListener('change', onChange));
    }
    // widened with the sheet open: the panel beside the tree takes over, the sheet closes
    effect(() => {
      if (this.isWide()) untracked(() => void this.sheet?.dismiss());
    });
  }

  /******************************* actions *************************************** */
  protected onTargetChange(value: unknown): void {
    const target: SitemapTarget = value === 'web' ? 'web' : 'app';
    if (target === this.activeTarget()) return;
    this.selectedTarget.set(target);
    // keep the router and the url in step (bookmark, reload, re-tapping «Sitemap»); the page is reused,
    // the `target` input follows the route
    void this.router.navigate(['/private/sitemap', target], { replaceUrl: true });
  }

  /** The header «+»: the top-level add of the active tab, independent of the «…» menu `c-sitemap`. */
  protected async addTop(): Promise<void> {
    if (this.activeTarget() === 'web') await showWebsiteTopActions(this.websiteStore, this.actionSheetController);
    else await this.menuStore.edit(undefined, false);
  }

  /** Wide screens show the selection in the panel beside the tree; narrow ones open it as a sheet from below. */
  protected async onRowSelected(row: SitemapRow): Promise<void> {
    this.selectedRow.set(row);
    if (this.isWide()) return;
    const { SitemapDetailModal } = await import('./sitemap-detail.modal');
    const modal = await this.modalController.create({
      component: SitemapDetailModal,
      componentProps: { row, target: this.activeTarget() },
      breakpoints: [0, 0.5, 0.9],
      initialBreakpoint: 0.5,
      // the page's injector: the sheet's detail view uses this page's MenuGraphStore and WebsiteSitemapStore
      injector: this.injector,
    });
    this.sheet = modal;
    void modal.onDidDismiss().then(() => {
      if (this.sheet === modal) this.sheet = undefined;
    });
    await modal.present();
  }

  /** The help of the page; the publish part only with a website. */
  protected async showHelp(): Promise<void> {
    const { SitemapHelpModal } = await import('./sitemap-help.modal');
    const modal = await this.modalController.create({
      component: SitemapHelpModal,
      componentProps: {
        i18n: this.websiteStore.i18n,
        showWebsite: this.hasWebsite(),
      },
    });
    await modal.present();
  }

  public async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return; // dismissed without choosing an item (backdrop/escape) — not an error
    const isWeb = this.activeTarget() === 'web';
    switch (selectedMethod) {
      case 'add':
        if (isWeb) await showWebsiteTopActions(this.websiteStore, this.actionSheetController);
        else await this.menuStore.edit(undefined, false);
        break;
      case 'exportRaw': await this.exportGraph('raw'); break;
      case 'exportXml': await this.exportGraph('xml'); break;
      case 'publish':
        if (isWeb) await this.websiteStore.publish();
        else await showToast(this.toastController, this.websiteStore.i18n.sitemap_web_only());
        break;
      case 'rollback':
        if (isWeb) await this.websiteStore.rollback();
        else await showToast(this.toastController, this.websiteStore.i18n.sitemap_web_only());
        break;
      default: error(undefined, `Sitemap.onPopoverDismiss: unknown method ${selectedMethod}`);
    }
  }

  /** The export reads the graph's tree: make sure it points at the active target. */
  private async exportGraph(type: 'raw' | 'xml'): Promise<void> {
    this.setGraphSource(this.activeTarget());
    await this.graphStore.export(type);
  }

  /** Point the graph at the app menu or at the tenant's website navigation. */
  private setGraphSource(target: SitemapTarget): void {
    this.graphStore.setSource(target, target === 'web' ? (this.websiteStore.website() ?? null) : null);
  }
}
