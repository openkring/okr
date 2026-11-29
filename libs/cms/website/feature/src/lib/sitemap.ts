import { Component, computed, effect, inject, input, linkedSignal, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import {
  ActionSheetController, IonButton, IonButtons, IonContent, IonIcon, IonLabel, IonPopover, IonSegment,
  IonSegmentButton, ModalController, ToastController,
} from '@ionic/angular';

import { WebsiteNode } from '@okr/shared-models';
import { AppStore } from '@okr/shared-feature';
import { SvgIconPipe } from '@okr/shared-pipes';
import { Header, Spinner } from '@okr/shared-ui';
import { error, showToast } from '@okr/shared-util-angular';
import { contextMenuId } from '@okr/shared-util-core';
import { Menu, MenuItemsStore, MenuStore } from '@okr/cms-menu-feature';
import { HostingDomains, MenuGraph, MenuGraphStore, MenuTree, PageStore } from '@okr/cms-page-feature';
import { SITEMAP_LEVELS, SitemapLevel, SitemapTarget, resolveSitemapTarget } from '@okr/cms-website-util';

import { WebsiteSitemapStore } from './website-sitemap.store';
import { WebsiteNavTree, showWebsiteNodeActions, showWebsiteTopActions } from './website-nav-tree';

const DEFAULT_CONTEXT_MENU = 'c-sitemap';

/**
 * One sitemap for the app and the website (spec 1.185 §6), on `/private/sitemap[/:target]`.
 *  - the segment chooses the target (App · Website); it only shows when the tenant has a website
 *    (`websites/{tenantId}`, one site per tenant)
 *  - the level button steps through `SITEMAP_LEVELS`: 'nav' is the editable navigation tree
 *    (app: `MenuTree` with drag and drop per parent; website: `WebsiteNavTree`), the levels 1–3 / all
 *    are the read-only dependency graph (`MenuGraph`) with pages, sections and context menus
 *  - one «…» menu (`c-sitemap`): add, export raw / xml, and publish / rollback for the website
 */
@Component({
  selector: 'okr-sitemap',
  standalone: true,
  imports: [
    SvgIconPipe, Header, Spinner, Menu, MenuTree, MenuGraph, HostingDomains, WebsiteNavTree,
    IonContent, IonButtons, IonButton, IonIcon, IonPopover, IonSegment, IonSegmentButton, IonLabel,
  ],
  providers: [WebsiteSitemapStore, MenuGraphStore],
  styles: [`
    .controls { display: flex; align-items: center; gap: 16px; padding: 8px 16px 0; }
    .controls ion-segment { flex: 1; max-width: 400px; }
    .level-label { font-size: 0.8rem; }
    .level ion-button { --padding-start: 10px; --padding-end: 10px; min-width: 56px; }
    .level { display: flex; align-items: center; gap: 8px; }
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
        <div class="level">
          <span class="level-label">{{ websiteStore.i18n.sitemap_level_label() }}</span>
          <ion-button size="small" fill="outline" (click)="cycleLevel()">{{ levelLabel() }}</ion-button>
        </div>
      </div>

      @if (isResolving()) {
        <okr-spinner />
      } @else if (level() === 'nav') {
        @if (activeTarget() === 'web') {
          <okr-website-nav-tree />
        } @else {
          <okr-menu-tree [editable]="true" />
        }
      } @else {
        <okr-menu-graph [mode]="activeTarget()" [website]="activeTarget() === 'web' ? (websiteStore.website() ?? null) : null"
          [showLevel]="false" (websiteNodeSelected)="showWebsiteActions($event)" />
      }
    </ion-content>
  `,
})
export class Sitemap {
  protected readonly websiteStore = inject(WebsiteSitemapStore);
  protected readonly menuItemsStore = inject(MenuItemsStore);
  private readonly graphStore = inject(MenuGraphStore);
  private readonly menuStore = inject(MenuStore);
  private readonly pageStore = inject(PageStore);
  private readonly appStore = inject(AppStore);
  private readonly router = inject(Router);
  private readonly modalController = inject(ModalController);
  private readonly toastController = inject(ToastController);
  private readonly actionSheetController = inject(ActionSheetController);

  // inputs (route-bound: an unbound route input arrives as undefined, so the default is restored in the transform)
  /** route param `:target` — 'app' | 'web'; anything else, or 'web' without a website, shows the app */
  public readonly target = input<string>();
  public readonly contextMenuName = input<string, string | undefined>(DEFAULT_CONTEXT_MENU, {
    transform: (v) => v || DEFAULT_CONTEXT_MENU,
  });

  // state
  protected readonly popupId = contextMenuId('c_sitemap');
  /** the segment overrides the route param until the route changes it again */
  private readonly selectedTarget = linkedSignal(() => this.target());
  protected readonly level = signal<SitemapLevel>('nav');

  // derived
  /** one website per tenant: `websites/{tenantId}` */
  protected readonly siteId = computed(() => this.appStore.tenantId());
  protected readonly hasWebsite = computed(() => !!this.websiteStore.website());
  protected readonly activeTarget = computed<SitemapTarget>(() => resolveSitemapTarget(this.selectedTarget(), this.hasWebsite()));
  /** the website tab was asked for and the site is still loading: wait instead of flashing the app tab */
  protected readonly isResolving = computed(() => this.selectedTarget() === 'web' && this.websiteStore.isLoading());
  protected readonly levelLabel = computed(() => {
    const level = this.level();
    if (level === 'nav') return this.websiteStore.i18n.sitemap_level_nav();
    if (level === 'all') return this.websiteStore.i18n.sitemap_level_all();
    return String(level);
  });
  private readonly graphReady = computed(() => this.graphStore.allExpandableIds().length > 0);

  constructor() {
    effect(() => this.websiteStore.setSiteId(this.siteId()));
    // Expand the graph to the chosen level whenever the level or the target changes, and once its tree has
    // loaded. The source is set here too, so that the level is computed on the right tree.
    effect(() => {
      const level = this.level();
      const target = this.activeTarget();
      this.graphReady();
      if (level === 'nav') return;
      untracked(() => {
        this.setGraphSource(target);
        this.graphStore.setLevel(level);
      });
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

  protected cycleLevel(): void {
    const index = SITEMAP_LEVELS.indexOf(this.level());
    this.level.set(SITEMAP_LEVELS[(index + 1) % SITEMAP_LEVELS.length]);
  }

  protected async showWebsiteActions(node: WebsiteNode): Promise<void> {
    await showWebsiteNodeActions(this.websiteStore, this.actionSheetController, node);
  }

  /** The help of both targets (graph texts + website texts); the website part only with a website. */
  protected async showHelp(): Promise<void> {
    const { SitemapHelpModal } = await import('./sitemap-help.modal');
    const modal = await this.modalController.create({
      component: SitemapHelpModal,
      componentProps: {
        pageI18n: this.pageStore.i18n,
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

  /** The export reads the graph's tree, which is only kept current while the graph is shown: set its source first. */
  private async exportGraph(type: 'raw' | 'xml'): Promise<void> {
    this.setGraphSource(this.activeTarget());
    await this.graphStore.export(type);
  }

  /** Point the graph at the app menu or at the tenant's website navigation. */
  private setGraphSource(target: SitemapTarget): void {
    this.graphStore.setSource(target, target === 'web' ? (this.websiteStore.website() ?? null) : null);
  }
}
