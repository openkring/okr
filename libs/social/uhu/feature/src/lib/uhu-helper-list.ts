import { Component, computed, effect, inject, input, untracked } from '@angular/core';
import {
  IonButtons, IonChip, IonContent, IonHeader, IonLabel, IonMenuButton, IonSegment, IonSegmentButton, IonTitle, IonToolbar,
} from '@ionic/angular';

import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { UhuHelperCard } from '@okr/social-uhu-ui';

import { UHU_ALL, UhuHelperSegment, UhuStore } from './uhu.store';

const LANGUAGES = ['de', 'fr', 'it', 'en', 'es'] as const;

/**
 * «Hilfe finden» — route `uhu/helpers` (spec 1.188 §14.2). Segment «Allgemein» (1LS) / «In unserem Verein» (2LS,
 * admins first); filters: topic, language, «Anruf möglich». Order comes from `sortHelpers`, never by price.
 * A tap opens the profile; «Anfrage senden» there continues in the store.
 */
@Component({
  selector: 'okr-uhu-helper-list',
  standalone: true,
  imports: [
    Spinner, EmptyList, ListFilter, UhuHelperCard,
    IonHeader, IonToolbar, IonButtons, IonMenuButton, IonTitle, IonContent, IonSegment, IonSegmentButton, IonLabel, IonChip,
  ],
  providers: [UhuStore],
  styles: [`.chips { display: flex; flex-wrap: wrap; padding: 4px 8px 0; } .card { cursor: pointer; }`],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ store.visibleHelpers().length }} {{ store.i18n.find_help() }}</ion-title>
      </ion-toolbar>
      <ion-toolbar>
        <ion-segment [value]="store.helperSegment()" (ionChange)="onSegmentChange($event.detail.value)">
          <ion-segment-button value="general"><ion-label>{{ store.i18n.segment_general() }}</ion-label></ion-segment-button>
          <ion-segment-button value="club"><ion-label>{{ store.i18n.segment_club() }}</ion-label></ion-segment-button>
        </ion-segment>
      </ion-toolbar>
      <okr-list-filter
        (searchTermChanged)="store.setSearchTerm($event)"
        [strings]="topicOptions()" [stringLabels]="topicOptionLabels()" stringsName="uhuTopic" [stringsLabel]="store.i18n.filter_topic()"
        [selectedString]="store.topicFilter() || allKey"
        (stringsChanged)="store.setTopicFilter($event)" />
      <div class="chips">
        @for (language of languages(); track language.key) {
          <ion-chip [outline]="store.languageFilter() !== language.key" (click)="store.setLanguageFilter(language.key)">{{ language.label }}</ion-chip>
        }
        <ion-chip [outline]="!store.callOnly()" (click)="store.setCallOnly(!store.callOnly())">{{ store.i18n.filter_call() }}</ion-chip>
      </div>
    </ion-header>
    <ion-content>
      @if (!store.enabled()) {
        <okr-empty-list [message]="store.i18n.not_enabled()" />
      } @else if (store.isLoadingHelpers()) {
        <okr-spinner />
      } @else if (store.visibleHelpers().length === 0) {
        <okr-empty-list [message]="store.i18n.empty_helpers()" />
      } @else {
        @for (helper of store.visibleHelpers(); track helper.okey) {
          <okr-uhu-helper-card class="card" [helper]="helper" [i18n]="store.i18n" [topicLabels]="store.topicLabelMap()" (click)="store.openHelper(helper)" />
        }
      }
    </ion-content>
  `,
})
export class UhuHelperList {
  protected readonly store = inject(UhuStore);
  protected readonly allKey = UHU_ALL;

  /**
   * `?topic=<key>` — the initial topic filter (the decline/expiry pushes link to `/private/uhu/helpers?topic=<key>`).
   * Route input; withComponentInputBinding writes `undefined` when the param is absent, hence no default and the guard.
   */
  public readonly topic = input<string | undefined>(undefined);

  constructor() {
    effect(() => {
      const topic = this.topic();
      if (topic) untracked(() => this.store.setTopicFilter(topic));
    });
  }

  protected readonly topicOptions = computed(() => (this.store.topicKeys().length > 0 ? [UHU_ALL, ...this.store.topicKeys()] : []));
  protected readonly topicOptionLabels = computed(() => [this.store.i18n.filter_all(), ...this.store.topicLabelList()]);

  protected readonly languages = computed(() => {
    const i18n = this.store.i18n;
    const names: Record<(typeof LANGUAGES)[number], string> = { de: i18n.language_de(), fr: i18n.language_fr(), it: i18n.language_it(), en: i18n.language_en(), es: i18n.language_es() };
    return LANGUAGES.map((key) => ({ key, label: names[key] }));
  });

  protected onSegmentChange(value: string | number | undefined): void {
    if (value === 'general' || value === 'club') this.store.setHelperSegment(value as UhuHelperSegment);
  }
}
