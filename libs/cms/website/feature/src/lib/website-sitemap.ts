import { Component, computed, effect, inject, input, signal, viewChild } from '@angular/core';
import { ActionSheetController, IonContent, IonLabel, IonSegment, IonSegmentButton } from '@ionic/angular';

import { WebsiteNode } from '@okr/shared-models';
import { Header } from '@okr/shared-ui';
import { fill } from '@okr/shared-util-core';
import { HostingDomains, MenuGraph, MenuGraphStore, SitemapView } from '@okr/cms-page-feature';

import { WebsiteSitemapStore } from './website-sitemap.store';
import { WebsiteNavTree, showWebsiteNodeActions } from './website-nav-tree';

/**
 * The website navigation of one site (`websites/{siteId}`) in two views (segment, default «Website»):
 *  - website: the editable tree (`WebsiteNavTree`)
 *  - system:  the same navigation as a dependency graph with pages and sections (`MenuGraph`,
 *             mode 'web'); a click on a navigation node opens the same ActionSheet
 */
@Component({
  selector: 'okr-website-sitemap',
  standalone: true,
  imports: [
    Header, WebsiteNavTree,
    IonContent, IonLabel, IonSegment, IonSegmentButton,
    MenuGraph, HostingDomains,
  ],
  providers: [WebsiteSitemapStore, MenuGraphStore],
  template: `
    <okr-header [i18n]="{ title: title() }"
      [actionIcon]="canAdd() && view() === 'website' ? 'add' : ''" [actionTitle]="store.i18n.sitemap_add_top()"
      (actionClicked)="navTree()?.showTopActions()" />
    <ion-content>
      @if (!store.isLoading() && store.website()) {
        <okr-hosting-domains kind="website" [siteId]="siteId()" />
        <ion-segment [value]="view()" (ionChange)="onViewChange($event.detail.value)">
          <ion-segment-button value="website">
            <ion-label>{{ store.i18n.sitemap_view_website() }}</ion-label>
          </ion-segment-button>
          <ion-segment-button value="system">
            <ion-label>{{ store.i18n.sitemap_view_system() }}</ion-label>
          </ion-segment-button>
        </ion-segment>
      }
      @if (view() === 'system' && !store.isLoading() && store.website()) {
        <okr-menu-graph mode="web" [website]="store.website() ?? null" (websiteNodeSelected)="showActions($event)" />
      } @else {
        <okr-website-nav-tree />
      }
    </ion-content>
  `,
})
export class WebsiteSitemap {
  protected readonly store = inject(WebsiteSitemapStore);
  private readonly actionSheetController = inject(ActionSheetController);
  protected readonly navTree = viewChild(WebsiteNavTree);

  /** route param `:siteId` (= tenant id for now, design §6.1) */
  public readonly siteId = input('');

  protected readonly view = signal<SitemapView>('website');

  protected onViewChange(value: unknown): void {
    this.view.set(value === 'system' ? 'system' : 'website');
  }
  protected readonly canAdd = computed(() => this.store.canEdit() && !!this.store.website());
  protected readonly title = computed(() => {
    const name = this.store.siteName() || this.store.i18n.sitemap_title();
    if (!this.store.website()) return name;
    return `${name} · ${fill(this.store.i18n.sitemap_count(), { count: this.store.nodeCount() })}`;
  });

  constructor() {
    effect(() => this.store.setSiteId(this.siteId() ?? ''));
  }

  protected async showActions(node: WebsiteNode): Promise<void> {
    await showWebsiteNodeActions(this.store, this.actionSheetController, node);
  }
}
