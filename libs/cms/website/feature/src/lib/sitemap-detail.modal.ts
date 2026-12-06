import { Component, inject, input } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { AppSitemapRow, SitemapTarget, WebSitemapRow } from '@okr/cms-website-util';

import { SitemapDetail } from './sitemap-detail';

/**
 * The detail view of a sitemap entry as a sheet from below, for screens too narrow for the side panel
 * (spec 1.201 §4). The opener passes its own injector, so `SitemapDetail` reaches the page's
 * `MenuGraphStore` and `WebsiteSitemapStore`. Closes itself after «Seite anzeigen».
 */
@Component({
  selector: 'okr-sitemap-detail-modal',
  standalone: true,
  imports: [SitemapDetail, IonContent],
  template: `
    <ion-content>
      <okr-sitemap-detail [row]="row()" [target]="target()" (navigated)="close()" />
    </ion-content>
  `,
})
export class SitemapDetailModal {
  private readonly modalController = inject(ModalController);

  public readonly row = input<AppSitemapRow | WebSitemapRow | null>(null);
  public readonly target = input<SitemapTarget>('app');

  protected async close(): Promise<void> {
    await this.modalController.dismiss();
  }
}
