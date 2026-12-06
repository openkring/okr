import { Component, input } from '@angular/core';
import { IonContent, IonItem, IonLabel, IonList, IonListHeader } from '@ionic/angular';

import { Header } from '@okr/shared-ui';
import { WebsiteI18n } from '@okr/cms-website-util';

/**
 * Help of the sitemap page (spec 1.201 §8): the tree, the detail view, moving entries (incl. «collapse first»
 * and the catalogue warning) and, with a website, publishing on the Website tab. Receives the already-resolved
 * i18n signals of `WebsiteSitemapStore` (no own store).
 */
@Component({
  selector: 'okr-sitemap-help-modal',
  standalone: true,
  imports: [Header, IonContent, IonList, IonListHeader, IonItem, IonLabel],
  styles: [`
    .intro { padding: 12px 16px; }
    .subtitle { font-size: 1.2rem; font-weight: bold; }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n().sitemap_help_title() }" [isModal]="true" />
    <ion-content>
      <p class="intro ion-text-wrap">{{ i18n().sitemap_help_intro() }}</p>

      <ion-list lines="none">
        <ion-list-header><ion-label class="subtitle">{{ i18n().sitemap_help_tree_title() }}</ion-label></ion-list-header>
        <ion-item><ion-label class="ion-text-wrap">{{ i18n().sitemap_help_tree() }}</ion-label></ion-item>
      </ion-list>

      <ion-list lines="none">
        <ion-list-header><ion-label class="subtitle">{{ i18n().sitemap_help_detail_title() }}</ion-label></ion-list-header>
        <ion-item><ion-label class="ion-text-wrap">{{ i18n().sitemap_help_detail() }}</ion-label></ion-item>
      </ion-list>

      <ion-list lines="none">
        <ion-list-header><ion-label class="subtitle">{{ i18n().sitemap_help_move_title() }}</ion-label></ion-list-header>
        <ion-item><ion-label class="ion-text-wrap">{{ i18n().sitemap_help_move() }}</ion-label></ion-item>
        <ion-item><ion-label class="ion-text-wrap">{{ i18n().sitemap_help_move_into() }}</ion-label></ion-item>
        <ion-item><ion-label class="ion-text-wrap">{{ i18n().sitemap_help_move_catalogue() }}</ion-label></ion-item>
      </ion-list>

      @if (showWebsite()) {
        <ion-list lines="none">
          <ion-list-header><ion-label class="subtitle">{{ i18n().sitemap_help_publish_title() }}</ion-label></ion-list-header>
          <ion-item><ion-label class="ion-text-wrap">{{ i18n().sitemap_help_publish() }}</ion-label></ion-item>
        </ion-list>
      }
    </ion-content>
  `,
})
export class SitemapHelpModal {
  /** the sitemap help texts (`WebsiteSitemapStore.i18n`) */
  public readonly i18n = input.required<WebsiteI18n>();
  /** the tenant has a website: explain publishing */
  public readonly showWebsite = input(false);
}
