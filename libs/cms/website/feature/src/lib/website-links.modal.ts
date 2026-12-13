import { Component, computed, input } from '@angular/core';
import { IonContent, IonItem, IonLabel, IonList, IonNote } from '@ionic/angular';

import type { LinkCheckResult } from '@okr/cms-website-render';
import { Header } from '@okr/shared-ui';
import { fill } from '@okr/shared-util-core';
import { brokenLinkReason, WebsiteReviewI18n } from '@okr/cms-website-util';

/**
 * The result of «Links prüfen» for one website (spec 1.223): how much was crawled, whether the crawl stopped early,
 * and every broken (or uncheckable) link with the pages it is on. A viewer: header and content, nothing to save.
 */
@Component({
  selector: 'okr-website-links-modal',
  standalone: true,
  imports: [Header, IonContent, IonList, IonItem, IonLabel, IonNote],
  styles: [`
    .summary { padding: 12px 16px 0; }
    .url { word-break: break-all; }
    .found-on { white-space: normal; }
  `],
  template: `
    <okr-header [i18n]="{ title: title() }" [isModal]="true" />
    <ion-content>
      <p class="summary ion-text-wrap">{{ summary() }}</p>
      @if (result().truncated) {
        <p class="summary ion-text-wrap"><ion-note color="warning">{{ i18n().links_truncated() }}</ion-note></p>
      }
      @if (links().length === 0) {
        <p class="summary ion-text-wrap">{{ i18n().links_none() }}</p>
      } @else {
        <ion-list lines="full">
          @for (link of links(); track link.url) {
            <ion-item>
              <ion-label class="ion-text-wrap">
                <h3 class="url"><a [href]="link.url" target="_blank" rel="noopener noreferrer">{{ link.url }}</a></h3>
                <p><ion-note [color]="link.uncheckable ? 'medium' : 'danger'">{{ link.reason }}</ion-note></p>
                <p class="found-on">{{ i18n().links_found_on() }} {{ link.foundOn }}</p>
              </ion-label>
            </ion-item>
          }
        </ion-list>
      }
    </ion-content>
  `,
})
export class WebsiteLinksModal {
  public readonly i18n = input.required<WebsiteReviewI18n>();
  public readonly result = input.required<LinkCheckResult>();
  /** the site's name, shown in the title */
  public readonly siteName = input('');

  protected readonly title = computed(() =>
    this.siteName() ? `${this.i18n().links_title()}: ${this.siteName()}` : this.i18n().links_title());
  protected readonly summary = computed(() =>
    fill(this.i18n().links_summary(), { pages: this.result().pagesCrawled, urls: this.result().urlsChecked }));
  /** broken ones first, the uncheckable ones after them */
  protected readonly links = computed(() => [...this.result().broken]
    .sort((a, b) => Number(!!a.uncheckable) - Number(!!b.uncheckable))
    .map((link) => ({
      url: link.url,
      uncheckable: !!link.uncheckable,
      reason: brokenLinkReason(link, this.i18n()),
      foundOn: link.foundOn.join(', '),
    })));
}
