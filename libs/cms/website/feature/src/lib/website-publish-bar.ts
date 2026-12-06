import { Component, inject } from '@angular/core';
import { IonButton, IonNote } from '@ionic/angular';

import { WebsiteI18n, WebsiteWarningCode } from '@okr/cms-website-util';

import { WebsiteSitemapStore } from './website-sitemap.store';

const WARNING_KEYS: Partial<Record<WebsiteWarningCode, keyof WebsiteI18n>> = {
  homeMissing: 'warning_home_missing',
};

/**
 * The publish row of a website (spec 1.201 §4): the last-published note, «Vorherige Fassung wiederherstellen»
 * (admins, once there is a published version), «Veröffentlichen» and the site-level warnings.
 * Renders nothing without a website or without edit rights. The host provides `WebsiteSitemapStore`; the
 * sitemap shows it on the Website tab only.
 */
@Component({
  selector: 'okr-website-publish-bar',
  standalone: true,
  imports: [IonButton, IonNote],
  styles: [`
    :host { display: block; }
    .bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 4px 8px; }
    .note { font-size: 0.8rem; }
    .warning { display: block; text-align: right; font-size: 0.8rem; }
  `],
  template: `
    @if (store.website() && store.canEdit()) {
      <div class="bar">
        <ion-note class="note">{{ store.lastPublishedText() }}</ion-note>
        @if (store.canRollback() && store.website()?.lastPublishedVersion) {
          <ion-button fill="clear" size="small" [disabled]="store.isPublishing()" (click)="store.rollback()">
            {{ store.i18n.rollback_action() }}
          </ion-button>
        }
        <ion-button size="small" [disabled]="store.isPublishing()" (click)="store.publish()">
          {{ store.i18n.publish_button() }}
        </ion-button>
      </div>
    }
    @if (store.website()) {
      @for (code of store.siteLevelWarnings(); track code) {
        <ion-note class="warning" color="warning">{{ siteWarningText(code) }}</ion-note>
      }
    }
  `,
})
export class WebsitePublishBar {
  protected readonly store = inject(WebsiteSitemapStore);

  protected siteWarningText(code: WebsiteWarningCode): string {
    const key = WARNING_KEYS[code];
    return key ? this.store.i18n[key]() : code;
  }
}
