import { Component, computed, input, signal } from '@angular/core';
import { IonAvatar, IonCard, IonCardContent, IonChip, IonIcon, IonLabel } from '@ionic/angular';

import { UhuHelperModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ImgDirective } from '@okr/shared-ui';
import { fill } from '@okr/shared-util-core';
import { getRatingSummary, UhuI18n } from '@okr/social-uhu-util';

/**
 * One helper in the «Hilfe finden» list (spec 1.188 §14.2): avatar or initials, display name, the club name
 * only when `showClub`, topics, languages, thanks count and stars (from 3 ratings on), and the partner chip when the
 * operator marked the helper (spec 1.188 Q6). No compensation here.
 */
@Component({
  selector: 'okr-uhu-helper-card',
  standalone: true,
  imports: [IonCard, IonCardContent, IonAvatar, IonChip, IonIcon, IonLabel, SvgIconPipe, ImgDirective],
  styles: [`
    :host { display: block; }
    ion-card { margin: 8px; }
    .row { display: flex; align-items: center; gap: 12px; }
    ion-avatar { flex: none; width: 48px; height: 48px; }
    .initials { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%;
      background: var(--ion-color-light); color: var(--ion-color-medium); font-weight: 600; }
    .text { min-width: 0; flex: 1; }
    .name { font-weight: 600; overflow-wrap: anywhere; }
    .sub { color: var(--ion-color-medium); font-size: 0.85rem; }
    .stars { display: inline-flex; align-items: center; gap: 2px; }
    .stars ion-icon { font-size: 14px; color: var(--ion-color-warning); }
    .paused { color: var(--ion-color-warning-shade); font-size: 0.85rem; }
    .chips { display: flex; flex-wrap: wrap; margin-top: 4px; }
    .partner { margin: 4px 0 0; }
  `],
  template: `
    <ion-card>
      <ion-card-content>
        <div class="row">
          <ion-avatar>
            @if (avatarUrl() && !avatarFailed()) {
              <img okrImg [src]="avatarUrl()" alt="" (error)="avatarFailed.set(true)" />
            } @else {
              <div class="initials">{{ initials() }}</div>
            }
          </ion-avatar>
          <div class="text">
            <div class="name">{{ helper().displayName }}</div>
            @if (helper().showClub && helper().homeTenantName) {
              <div class="sub">{{ helper().homeTenantName }}</div>
            }
            <div class="sub">
              @if (helper().thanksCount > 0) {
                <span>{{ helper().thanksCount }} {{ i18n().thanks_received() }}</span>
              }
              @if (rating().visible) {
                <span class="stars">
                  @for (n of starValues; track n) {
                    <ion-icon src="{{ (n <= roundedAverage() ? 'star' : 'star-outline') | svgIcon }}" />
                  }
                  {{ rating().average }} ({{ rating().count }})
                </span>
              } @else {
                <span>{{ i18n().few_ratings() }}</span>
              }
            </div>
            @if (helper().isPaused) {
              <div class="paused">{{ i18n().paused() }}</div>
            }
            @if (partnerLabel(); as partner) {
              <ion-chip class="partner" color="tertiary">
                <ion-icon src="{{ 'handshake' | svgIcon }}" />
                <ion-label>{{ partner }}</ion-label>
              </ion-chip>
            }
          </div>
        </div>
        @if (topicNames().length > 0 || languageNames().length > 0) {
          <div class="chips">
            @for (topic of topicNames(); track topic) {
              <ion-chip>{{ topic }}</ion-chip>
            }
            @for (language of languageNames(); track language) {
              <ion-chip outline>{{ language }}</ion-chip>
            }
          </div>
        }
      </ion-card-content>
    </ion-card>
  `,
})
export class UhuHelperCard {
  // inputs
  public readonly helper = input.required<UhuHelperModel>();
  public readonly i18n = input.required<UhuI18n>();
  public readonly avatarUrl = input('');
  /** topic key -> label; a key without label shows the key */
  public readonly topicLabels = input<Record<string, string>>({});

  protected readonly avatarFailed = signal(false);
  protected readonly starValues = [1, 2, 3, 4, 5];

  protected readonly rating = computed(() => getRatingSummary(this.helper()));
  /** «Partner: <name>» when the operator marked the helper (`partnerKey`; legacy docs lack the field) */
  protected readonly partnerLabel = computed(() => {
    const h = this.helper();
    return (h.partnerKey ?? '') !== '' ? fill(this.i18n().helper_partner(), { name: h.partnerName ?? '' }) : '';
  });
  protected readonly roundedAverage = computed(() => Math.round(this.rating().average));
  protected readonly initials = computed(() =>
    this.helper().displayName.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p.charAt(0).toUpperCase()).join(''));
  protected readonly topicNames = computed(() => this.helper().topicKeys.map((k) => this.topicLabels()[k] ?? k));
  protected readonly languageNames = computed(() => {
    const i18n = this.i18n();
    const names: Record<string, string> = { de: i18n.language_de(), fr: i18n.language_fr(), it: i18n.language_it(), en: i18n.language_en(), es: i18n.language_es() };
    return this.helper().languages.map((l) => names[l] ?? l);
  });
}
