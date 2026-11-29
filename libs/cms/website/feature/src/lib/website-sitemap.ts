import { Component, computed, effect, inject, input, viewChild } from '@angular/core';
import { IonContent } from '@ionic/angular';

import { Header } from '@okr/shared-ui';
import { fill } from '@okr/shared-util-core';

import { WebsiteSitemapStore } from './website-sitemap.store';
import { WebsiteNavTree } from './website-nav-tree';

/**
 * The former website sitemap page: header + the editable navigation tree of `websites/{siteId}`.
 * No route leads here any more — `private/website/sitemap/:siteId` redirects to `private/sitemap/web`
 * (spec 1.185 §6, `Sitemap`). Kept as a thin wrapper for one release, then deleted.
 */
@Component({
  selector: 'okr-website-sitemap',
  standalone: true,
  imports: [Header, WebsiteNavTree, IonContent],
  providers: [WebsiteSitemapStore],
  template: `
    <okr-header [i18n]="{ title: title() }"
      [actionIcon]="canAdd() ? 'add' : ''" [actionTitle]="store.i18n.sitemap_add_top()"
      (actionClicked)="navTree()?.showTopActions()" />
    <ion-content>
      <okr-website-nav-tree />
    </ion-content>
  `,
})
export class WebsiteSitemap {
  protected readonly store = inject(WebsiteSitemapStore);
  protected readonly navTree = viewChild(WebsiteNavTree);

  /** `websites/{siteId}` (= tenant id) */
  public readonly siteId = input('');

  protected readonly canAdd = computed(() => this.store.canEdit() && !!this.store.website());
  protected readonly title = computed(() => {
    const name = this.store.siteName() || this.store.i18n.sitemap_title();
    if (!this.store.website()) return name;
    return `${name} · ${fill(this.store.i18n.sitemap_count(), { count: this.store.nodeCount() })}`;
  });

  constructor() {
    effect(() => this.store.setSiteId(this.siteId() ?? ''));
  }
}
