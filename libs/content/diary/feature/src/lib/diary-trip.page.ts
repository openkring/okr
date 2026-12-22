import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import {
  IonBackButton, IonButton, IonButtons, IonCard, IonCardContent, IonCardHeader, IonCardSubtitle, IonCardTitle,
  IonContent, IonHeader, IonIcon, IonNote, IonTitle, IonToolbar,
} from '@ionic/angular';

import { diaryListUrl, encodeDiaryFilter, formatDiaryDate } from '@okr/content-diary-util';
import { TripModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ChangeConfirmation, Spinner, TextareaInputI18n } from '@okr/shared-ui';
import { RichTextInput } from '@okr/shared-ui-editor';

import { DiaryTripMap } from './diary-trip-map';
import { DiaryStore } from './diary.store';

/** The editor's empty document; treated as «no notes» so opening the page never marks it dirty. */
const EMPTY_EDITOR = '<p></p>';
function normaliseNotes(html: string | undefined): string {
  const value = (html ?? '').trim();
  return value === EMPTY_EDITOR ? '' : value;
}

/**
 * A travel trip of the diary (spec 1.114 §6): header with span and day count, an inline route map of
 * the trip's located entries (date order, `okr-diary-trip-map`) plus its own locations, and the trip notes.
 * Route: `diary/trip/:tripKey`. Leaflet loads inside `okr-route-map`, the rich-text engine through a dynamic
 * import (Pattern A, `lazy-loading` skill) — neither reaches the eager bundle.
 */
@Component({
  selector: 'okr-diary-trip-page',
  standalone: true,
  imports: [
    SvgIconPipe, Spinner, DiaryTripMap, ChangeConfirmation, RichTextInput,
    IonHeader, IonToolbar, IonButtons, IonBackButton, IonButton, IonIcon, IonTitle, IonContent,
    IonCard, IonCardHeader, IonCardTitle, IonCardSubtitle, IonCardContent, IonNote,
  ],
  providers: [DiaryStore],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-back-button defaultHref="/diary/all/c-diary" /></ion-buttons>
        <ion-title>{{ trip()?.name ?? '' }}</ion-title>
        @if (trip()) {
          <ion-buttons slot="end">
            <ion-button (click)="edit()" [attr.aria-label]="store.i18n.edit()">
              <ion-icon slot="icon-only" src="{{ 'edit' | svgIcon }}" />
            </ion-button>
          </ion-buttons>
        }
      </ion-toolbar>
      @if (notesDirty()) {
        <okr-change-confirmation [i18n]="confirmI18n()" (saveClicked)="saveNotes()" (cancelClicked)="resetNotes()" />
      }
    </ion-header>
    <ion-content>
      @if (store.tripsResource.isLoading() && !trip()) {
        <okr-spinner />
      } @else if (trip(); as trip) {
        <ion-card>
          <ion-card-header>
            <ion-card-title>{{ trip.name }}</ion-card-title>
            <ion-card-subtitle>{{ span() }} · {{ dayCount() }}</ion-card-subtitle>
          </ion-card-header>
          <ion-card-content>
            <ion-button fill="outline" size="small" (click)="showEntries()">{{ store.i18n.trip_show_entries() }}</ion-button>
          </ion-card-content>
        </ion-card>

        <ion-card>
          <ion-card-header><ion-card-title>{{ store.i18n.trip_map() }}</ion-card-title></ion-card-header>
          <ion-card-content>
            <okr-diary-trip-map #tripMap [trip]="trip" [entries]="entries()" (entryClicked)="openEntry($event)" />
            @if (tripMap.points().length === 0) {
              @if (store.isLoading() || tripMap.isLoading()) {
                <okr-spinner />
              } @else {
                <ion-note>{{ store.i18n.trip_no_points() }}</ion-note>
              }
            }
          </ion-card-content>
        </ion-card>

        <ion-card>
          <ion-card-header><ion-card-title>{{ store.i18n.trip_notes() }}</ion-card-title></ion-card-header>
          <ion-card-content>
            <okr-rich-text-input [i18n]="notesI18n" [value]="notes()" (valueChange)="notes.set($event)"
              [readOnly]="false" [copyable]="true" />
          </ion-card-content>
        </ion-card>
      } @else {
        <ion-note class="ion-padding">{{ store.i18n.trip_not_found() }}</ion-note>
      }
    </ion-content>
  `,
})
export class DiaryTripPage {
  protected readonly store = inject(DiaryStore);

  // route input — withComponentInputBinding writes undefined when the param is missing
  public readonly tripKey = input<string | undefined>('');

  protected readonly trip = computed((): TripModel | undefined => {
    const key = this.tripKey() ?? '';
    return key ? this.store.travelTrips().find(t => t.okey === key) : undefined;
  });

  /**
   * The trip's entries: the store's own trip filter (`initFromRoute('trip.<okey>')`), so the store
   * queries `listByTrip` instead of the year range, and an entry edited from the view modal reloads it.
   */
  protected readonly entries = computed(() => this.store.diaries());

  protected readonly span = computed(() => {
    const trip = this.trip();
    if (!trip) return '';
    return [trip.startDate, trip.endDate].filter(d => !!d).map(d => formatDiaryDate(d)).join(' – ');
  });

  protected readonly dayCount = computed(() => {
    // only day entries count; a legacy doc without `scope` is a day (Firestore reads skip model defaults)
    const count = this.entries().filter(entry => (entry.scope ?? 'day') === 'day').length;
    // single braces: translateAll strips Transloco's {{params}} (memory: translateall-strips-double-brace-params)
    return count === 1 ? this.store.i18n.trip_day() : this.store.i18n.trip_days().replace('{count}', String(count));
  });

  protected readonly confirmI18n = computed(() => ({ cancel: this.store.i18n.cancel(), save: this.store.i18n.save() }));

  // ---------------------------------------------------------------- notes
  /** the notes as last loaded or saved — seeded once per trip, not on every stream emission */
  private readonly savedNotes = signal('');
  protected readonly notes = signal('');
  private seededTripKey = '';
  protected readonly notesDirty = computed(() => normaliseNotes(this.notes()) !== normaliseNotes(this.savedNotes()));

  /** the card title names the notes; the editor carries no label of its own */
  protected readonly notesI18n: TextareaInputI18n = { name: 'notes', label: '', placeholder: '' };

  constructor() {
    // the store filters by this trip (its list is not shown here, only its entries are used)
    effect(() => {
      const key = this.tripKey() ?? '';
      if (key) untracked(() => this.store.initFromRoute(`trip.${key}`, 'c-diary'));
    });

    // seed the notes once per trip (a re-emitting trips stream must not wipe what is being typed)
    effect(() => {
      const trip = this.trip();
      if (!trip || trip.okey === this.seededTripKey) return;
      this.seededTripKey = trip.okey;
      untracked(() => {
        this.savedNotes.set(trip.notes ?? '');
        this.notes.set(trip.notes ?? '');
      });
    });
  }

  /******************************* actions *************************************** */
  protected async edit(): Promise<void> {
    const trip = this.trip();
    if (!trip) return;
    // the trip form does not carry the notes: keep the saved ones, the draft stays on screen
    await this.store.editTravelTrip({ ...trip, notes: this.savedNotes() });
  }

  protected async showEntries(): Promise<void> {
    const trip = this.trip();
    if (!trip) return;
    // not `store.setFilter`: this store already holds the trip filter and would apply it in place
    await this.store.navController.navigateForward(diaryListUrl(encodeDiaryFilter({ kind: 'trip', key: trip.okey, title: trip.name, from: '', to: '' }), 'c-diary'));
  }

  protected async saveNotes(): Promise<void> {
    const trip = this.trip();
    if (!trip) return;
    const notes = normaliseNotes(this.notes());
    const key = await this.store.diaryService.updateTravelTrip({ ...trip, notes }, this.store.currentUser());
    if (key) this.savedNotes.set(notes);
  }

  protected resetNotes(): void {
    this.notes.set(this.savedNotes());
  }

  protected async openEntry(diaryKey: string): Promise<void> {
    const diary = this.entries().find(entry => entry.okey === diaryKey);
    if (diary) await this.store.view(diary);
  }
}
