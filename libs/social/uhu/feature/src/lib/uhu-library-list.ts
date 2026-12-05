import { Component, computed, effect, inject, input, untracked } from '@angular/core';
import {
  IonButton, IonButtons, IonChip, IonCol, IonContent, IonGrid, IonHeader, IonIcon, IonLabel, IonMenuButton, IonNote, IonRow, IonSegment,
  IonSegmentButton, IonTitle, IonToolbar,
} from '@ionic/angular';

import { UhuEntryKind, UhuLibraryEntryModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { UhuLibraryCard } from '@okr/social-uhu-ui';
import { uhuEntryStatusLabel } from '@okr/social-uhu-util';

import { UhuLibrarySegment, UhuLibrarySort, UhuLibraryStore } from './uhu-library.store';
import { UHU_ALL } from './uhu.store';

const LANGUAGES = ['de', 'fr', 'it', 'en', 'es'] as const;
const KINDS: UhuEntryKind[] = ['guide', 'video'];
const SORTS: UhuLibrarySort[] = ['newest', 'best'];

/**
 * «Bibliothek» — route `uhu/library` (spec 1.188 §10): guides and videos of 1LS helpers. Segment «Alle» (published) /
 * «Meine Beiträge» (own entries, drafts and hidden ones with their state); filters: topic, language, kind, text;
 * sort: newest or best; below them «Themen folgen» (one chip per topic for the Monday digest). A tap opens the entry
 * page. «Beitrag schreiben» shows only for a person who may publish. Where the club switched UHU off, the route still
 * exists (core block, like the moderation page) and shows the author's own entries only, to withdraw or remove them;
 * the profile's «Meine Daten» links here.
 */
@Component({
  selector: 'okr-uhu-library-list',
  standalone: true,
  imports: [
    Spinner, EmptyList, ListFilter, UhuLibraryCard, SvgIconPipe,
    IonHeader, IonToolbar, IonButtons, IonButton, IonMenuButton, IonTitle, IonIcon, IonContent, IonSegment, IonSegmentButton, IonLabel,
    IonChip, IonNote, IonGrid, IonRow, IonCol,
  ],
  providers: [UhuLibraryStore],
  styles: [`
    .chips { display: flex; flex-wrap: wrap; padding: 4px 8px 0; }
    .card { cursor: pointer; }
    .state { display: block; padding: 0 16px; }
    .own-only { display: block; padding: 12px 16px 0; }
    .follow { padding: 8px 8px 0; }
    .follow-title { display: block; padding: 0 8px; font-size: 0.85rem; color: var(--ion-color-medium); }
    .follow-hint { display: block; padding: 0 8px 4px; }
    ion-col { padding: 0; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ store.visibleEntries().length }}/{{ store.entriesOfSegment().length }} {{ store.i18n.entry_list_title() }}</ion-title>
        @if (store.canSubmit()) {
          <ion-buttons slot="end">
            <ion-button (click)="store.add()">
              <ion-icon slot="start" src="{{ 'add-circle' | svgIcon }}" />
              <ion-label class="ion-hide-sm-down">{{ store.i18n.entry_write() }}</ion-label>
            </ion-button>
          </ion-buttons>
        }
      </ion-toolbar>
      @if (store.enabled()) {
        <ion-toolbar>
          <ion-segment [value]="store.segment()" (ionChange)="onSegmentChange($event.detail.value)">
            <ion-segment-button value="all"><ion-label>{{ store.i18n.filter_all() }}</ion-label></ion-segment-button>
            <ion-segment-button value="mine"><ion-label>{{ store.i18n.entry_mine() }}</ion-label></ion-segment-button>
          </ion-segment>
        </ion-toolbar>
      }
      <okr-list-filter
        (searchTermChanged)="store.setSearchTerm($event)"
        [strings]="topicOptions()" [stringLabels]="topicOptionLabels()" stringsName="uhuLibraryTopic" [stringsLabel]="store.i18n.entry_filter_topic()"
        [selectedString]="store.topicFilter() || allKey"
        (stringsChanged)="store.setTopicFilter($event)" />
      <div class="chips">
        @for (sort of sorts(); track sort.key) {
          <ion-chip [outline]="store.sort() !== sort.key" (click)="store.setSort(sort.key)">{{ sort.label }}</ion-chip>
        }
        @for (kind of kinds(); track kind.key) {
          <ion-chip [outline]="store.kindFilter() !== kind.key" (click)="store.setKindFilter(kind.key)">{{ kind.label }}</ion-chip>
        }
        @for (language of languages(); track language.key) {
          <ion-chip [outline]="store.languageFilter() !== language.key" (click)="store.setLanguageFilter(language.key)">{{ language.label }}</ion-chip>
        }
      </div>
    </ion-header>
    <ion-content>
      @if (store.enabled() && store.topicKeys().length > 0 && store.personKey()) {
        <div class="follow">
          <span class="follow-title">{{ store.i18n.follow_title() }}</span>
          <div class="chips">
            @for (topic of followChips(); track topic.key) {
              <ion-chip [outline]="!topic.followed" [disabled]="store.followSaving() || !store.followReady()" (click)="store.toggleFollow(topic.key)">
                @if (topic.followed) {
                  <ion-icon src="{{ 'checkmark' | svgIcon }}" />
                }
                <ion-label>{{ topic.label }}</ion-label>
              </ion-chip>
            }
          </div>
          <ion-note class="follow-hint">{{ store.i18n.follow_hint() }}</ion-note>
        </div>
      }
      @if (store.isLoading()) {
        <okr-spinner />
      } @else if (!store.enabled() && store.mine().length === 0) {
        <okr-empty-list [message]="store.i18n.not_enabled()" />
      } @else if (store.visibleEntries().length === 0) {
        <okr-empty-list [message]="store.i18n.entry_empty()" />
      } @else {
        @if (!store.enabled()) {
          <ion-note class="own-only">{{ store.i18n.own_entries_only() }}</ion-note>
        }
        <ion-grid>
          <ion-row>
            @for (entry of store.visibleEntries(); track entry.okey) {
              <ion-col size="12" size-md="6" size-xl="4">
                @if (store.activeSegment() === 'mine') {
                  <ion-note class="state">{{ stateLabel(entry) }}</ion-note>
                }
                <okr-uhu-library-card class="card"
                  [entry]="entry" [i18n]="store.i18n" [topicLabels]="store.topicLabelMap()"
                  [isStale]="store.isStale(entry)" [average]="store.average(entry)"
                  (click)="store.openEntry(entry)" />
              </ion-col>
            }
          </ion-row>
        </ion-grid>
      }
    </ion-content>
  `,
})
export class UhuLibraryList {
  protected readonly store = inject(UhuLibraryStore);
  protected readonly allKey = UHU_ALL;

  /**
   * `?topic=<key>` — the initial topic filter. Route input; withComponentInputBinding writes `undefined` when the
   * param is absent, hence no default and the guard.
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

  /** «Themen folgen»: one chip per topic, filled when the reader follows it (the Monday digest) */
  protected readonly followChips = computed(() => {
    const followed = new Set(this.store.followedTopicKeys());
    const labels = this.store.topicLabelMap();
    return this.store.topicKeys().map((key) => ({ key, label: labels[key] ?? key, followed: followed.has(key) }));
  });

  protected readonly languages = computed(() => {
    const i18n = this.store.i18n;
    const names: Record<(typeof LANGUAGES)[number], string> = { de: i18n.language_de(), fr: i18n.language_fr(), it: i18n.language_it(), en: i18n.language_en(), es: i18n.language_es() };
    return LANGUAGES.map((key) => ({ key, label: names[key] }));
  });

  protected readonly kinds = computed(() => {
    const i18n = this.store.i18n;
    return KINDS.map((key) => ({ key, label: key === 'video' ? i18n.entry_kind_video() : i18n.entry_kind_guide() }));
  });

  protected readonly sorts = computed(() => {
    const i18n = this.store.i18n;
    return SORTS.map((key) => ({ key, label: key === 'best' ? i18n.entry_sort_best() : i18n.entry_sort_newest() }));
  });

  protected stateLabel(entry: UhuLibraryEntryModel): string {
    const i18n = this.store.i18n;
    return uhuEntryStatusLabel(i18n, entry);
  }

  protected onSegmentChange(value: string | number | undefined): void {
    if (value === 'all' || value === 'mine') this.store.setSegment(value as UhuLibrarySegment);
  }
}
