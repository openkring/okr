import { Component, computed, input } from '@angular/core';
import { IonCard, IonCardContent, IonChip, IonIcon } from '@ionic/angular';

import { UhuLibraryEntryModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { fill } from '@okr/shared-util-core';
import { UhuI18n } from '@okr/social-uhu-util';

/**
 * One entry in the help library (spec 1.188 §10): title, summary, kind, language, author, the «möglicherweise veraltet»
 * note, thanks count and the average (the caller passes it only from the third rating). Never a price (anti-goal:
 * no shop feel).
 */
@Component({
  selector: 'okr-uhu-library-card',
  standalone: true,
  imports: [IonCard, IonCardContent, IonChip, IonIcon, SvgIconPipe],
  styles: [`
    :host { display: block; }
    ion-card { margin: 8px; }
    .head { display: flex; align-items: center; gap: 8px; }
    .head ion-icon { flex: none; font-size: 20px; color: var(--ion-color-medium); }
    .title { font-weight: 600; overflow-wrap: anywhere; }
    .summary { margin: 4px 0; overflow-wrap: anywhere; }
    .sub { color: var(--ion-color-medium); font-size: 0.85rem; display: flex; flex-wrap: wrap; gap: 4px 12px; }
    .stars { display: inline-flex; align-items: center; gap: 2px; }
    .stars ion-icon { font-size: 14px; color: var(--ion-color-warning); }
    .stale { color: var(--ion-color-warning-shade); font-size: 0.85rem; }
    .chips { display: flex; flex-wrap: wrap; margin-top: 4px; }
  `],
  template: `
    <ion-card>
      <ion-card-content>
        <div class="head">
          <ion-icon src="{{ kindIcon() | svgIcon }}" />
          <div class="title">{{ entry().title }}</div>
        </div>
        @if (entry().summary) {
          <div class="summary">{{ entry().summary }}</div>
        }
        <div class="sub">
          <span>{{ kindLabel() }}</span>
          <span>{{ languageLabel() }}</span>
          @if (entry().authorName) {
            <span>{{ byLabel() }}</span>
          }
          @if (entry().thanksCount > 0) {
            <span>{{ entry().thanksCount }} {{ i18n().thanks_received() }}</span>
          }
          @if (average() !== undefined) {
            <span class="stars">
              @for (n of starValues; track n) {
                <ion-icon src="{{ (n <= roundedAverage() ? 'star' : 'star-outline') | svgIcon }}" />
              }
              {{ avgText() }} ({{ entry().ratingCount }})
            </span>
          }
        </div>
        @if (isStale()) {
          <div class="stale">{{ i18n().entry_stale() }}</div>
        }
        @if (topicNames().length > 0) {
          <div class="chips">
            @for (topic of topicNames(); track topic) {
              <ion-chip>{{ topic }}</ion-chip>
            }
          </div>
        }
      </ion-card-content>
    </ion-card>
  `,
})
export class UhuLibraryCard {
  // inputs
  public readonly entry = input.required<UhuLibraryEntryModel>();
  public readonly i18n = input.required<UhuI18n>();
  /** topic key -> label; a key without label shows the key */
  public readonly topicLabels = input<Record<string, string>>({});
  public readonly isStale = input(false);
  /** the average rating, or undefined below three ratings (`entryAverage`) */
  public readonly average = input<number | undefined>(undefined);

  protected readonly starValues = [1, 2, 3, 4, 5];

  protected readonly roundedAverage = computed(() => Math.round(this.average() ?? 0));
  protected readonly avgText = computed(() => (this.average() ?? 0).toFixed(1));
  protected readonly kindIcon = computed(() => (this.entry().kind === 'video' ? 'video' : 'document'));
  protected readonly kindLabel = computed(() => (this.entry().kind === 'video' ? this.i18n().entry_kind_video() : this.i18n().entry_kind_guide()));
  protected readonly languageLabel = computed(() => {
    const i18n = this.i18n();
    const names: Record<string, string> = { de: i18n.language_de(), fr: i18n.language_fr(), it: i18n.language_it(), en: i18n.language_en(), es: i18n.language_es() };
    return names[this.entry().language] ?? this.entry().language;
  });
  protected readonly byLabel = computed(() => fill(this.i18n().entry_by(), { name: this.entry().authorName }));
  protected readonly topicNames = computed(() => this.entry().topicKeys.map((k) => this.topicLabels()[k] ?? k));
}
