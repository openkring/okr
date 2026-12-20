import { Component, computed, effect, input, model, output, signal } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonCol, IonGrid, IonIcon, IonRow } from '@ionic/angular';

import { LONG_NAME_LENGTH } from '@okr/shared-constants';
import { PlannedStop, TRANSPORT_MODES, TransportMode } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import {
  DateInput, DateInputI18n, ErrorNote, NumberInput, NumberInputI18n, StringSelect, StringSelectI18n, TextareaInput, TextareaInputI18n, TextInput, TextInputI18n,
} from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean } from '@okr/shared-util-core';
import {
  isCoordinate, JournalI18n, PLAN_LATITUDE_MAX, PLAN_LONGITUDE_MAX, PLAN_NOTE_MAX, PlanFormModel, PlanPosition, planValidations,
  transportLabelsOf,
} from '@okr/travel-journal-util';

/** Finds a place by its name; undefined when it is unknown or the search failed. Supplied by the caller (geocoding). */
export type PlanGeocode = (query: string) => Promise<{ lat: number; lng: number } | undefined>;
/** Lets the author tap a stop's point on a map (`plan` gives the other stops for orientation); undefined when cancelled. */
export type PlanPositionPick = (stop: PlannedStop, plan: PlannedStop[]) => Promise<PlanPosition | undefined>;

/**
 * «Reiseplan bearbeiten» (1.234): the planned stops in travel order. A stop is added by searching its place, or — when
 * the search does not know it (an Antarctic landing site) or is offline — without the search, its position typed in.
 * Each stop has its position — typed, or tapped on a map (to correct a wrong hit) — its dates, the transport to get there and a note the guests see.
 * The parent modal saves.
 */
@Component({
  selector: 'okr-journal-plan-form',
  standalone: true,
  imports: [
    TextInput, NumberInput, DateInput, StringSelect, TextareaInput, ErrorNote, SvgIconPipe,
    IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonGrid, IonRow, IonCol, IonButton, IonIcon,
  ],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px;} }
    .head { display: flex; align-items: center; gap: 4px; }
    .head ion-card-title { flex: 1; font-size: 1rem; }
    .hint { padding: 0 16px 12px; color: var(--ion-color-medium); font-size: 0.875rem; }
    .manual { margin: 0 8px 12px; }
  `],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row class="ion-align-items-center">
                <ion-col size="12" size-md="8">
                  <okr-text-input [i18n]="searchI18n()" [value]="query()" (valueChange)="query.set($event)"
                    [autofocus]="true" [maxLength]="longNameLength" [readOnly]="isReadOnly()" />
                </ion-col>
                <ion-col size="12" size-md="4">
                  <ion-button expand="block" fill="outline" [disabled]="isReadOnly() || searching() || !query().trim()" (click)="addStop()">
                    <ion-icon slot="start" src="{{ 'add' | svgIcon }}" />
                    {{ i18n().plan_add() }}
                  </ion-button>
                </ion-col>
              </ion-row>
            </ion-grid>
            @if (searchError(); as message) {
              <p class="hint" role="status">{{ message }}</p>
              <ion-button class="manual" fill="clear" size="small" [disabled]="isReadOnly() || !query().trim()" (click)="addManualStop()">
                <ion-icon slot="start" src="{{ 'add' | svgIcon }}" />
                {{ i18n().plan_add_manual() }}
              </ion-button>
            } @else if (stops().length === 0) {
              <p class="hint">{{ i18n().plan_empty() }}</p>
            }
            <okr-error-note [errors]="stopsErrors()" />
          </ion-card-content>
        </ion-card>

        @for (stop of stops(); track stop.key; let i = $index, first = $first, last = $last) {
          <ion-card>
            <ion-card-header class="head">
              <ion-card-title>{{ i + 1 }} · {{ stop.placeName }}</ion-card-title>
              @if (pickPosition()) {
                <ion-button fill="clear" size="small" [disabled]="isReadOnly()" [attr.aria-label]="i18n().plan_pick()" [title]="i18n().plan_pick()" (click)="pick(i)">
                  <ion-icon slot="icon-only" src="{{ 'map' | svgIcon }}" />
                </ion-button>
              }
              <ion-button fill="clear" size="small" [disabled]="isReadOnly() || first" [attr.aria-label]="i18n().plan_move_up()" (click)="move(i, -1)">
                <ion-icon slot="icon-only" src="{{ 'arrow-up' | svgIcon }}" />
              </ion-button>
              <ion-button fill="clear" size="small" [disabled]="isReadOnly() || last" [attr.aria-label]="i18n().plan_move_down()" (click)="move(i, 1)">
                <ion-icon slot="icon-only" src="{{ 'arrow-down' | svgIcon }}" />
              </ion-button>
              <ion-button fill="clear" size="small" color="danger" [disabled]="isReadOnly()" [attr.aria-label]="i18n().plan_delete()" (click)="remove(i)">
                <ion-icon slot="icon-only" src="{{ 'trash' | svgIcon }}" />
              </ion-button>
            </ion-card-header>
            <ion-card-content class="ion-no-padding">
              <ion-grid>
                <ion-row>
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="placeI18n()" [value]="stop.placeName" (valueChange)="onStopChange(i, 'placeName', $event)"
                      [maxLength]="longNameLength" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="errorsOf(i, 'placeName')" />
                  </ion-col>
                  <ion-col size="12" size-md="6">
                    <okr-string-select [i18n]="transportI18n()" [stringList]="transportValues" [labels]="transportLabels()"
                      [selectedString]="stop.transport ?? ''" (selectedStringChange)="onStopChange(i, 'transport', $event)" [readOnly]="isReadOnly()" />
                  </ion-col>
                </ion-row>
                <ion-row>
                  <ion-col size="12" size-md="6">
                    <okr-number-input [i18n]="latitudeI18n()" [value]="stop.latitude" (valueChange)="onPositionChange(i, 'latitude', $event)"
                      [min]="-latitudeMax" [max]="latitudeMax" [showHelper]="true" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="errorsOf(i, 'latitude')" />
                  </ion-col>
                  <ion-col size="12" size-md="6">
                    <okr-number-input [i18n]="longitudeI18n()" [value]="stop.longitude" (valueChange)="onPositionChange(i, 'longitude', $event)"
                      [min]="-longitudeMax" [max]="longitudeMax" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="errorsOf(i, 'longitude')" />
                  </ion-col>
                </ion-row>
                <ion-row>
                  <ion-col size="12" size-md="6">
                    <okr-date-input [i18n]="fromI18n()" [storeDate]="stop.startDate" (storeDateChange)="onStopChange(i, 'startDate', $event)"
                      [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="errorsOf(i, 'startDate')" />
                  </ion-col>
                  <ion-col size="12" size-md="6">
                    <okr-date-input [i18n]="toI18n()" [storeDate]="stop.endDate ?? ''" (storeDateChange)="onStopChange(i, 'endDate', $event)"
                      [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="errorsOf(i, 'endDate')" />
                  </ion-col>
                </ion-row>
                <ion-row>
                  <ion-col size="12">
                    <okr-textarea-input [i18n]="noteI18n()" [value]="stop.note ?? ''" (valueChange)="onStopChange(i, 'note', $event)"
                      [maxLength]="noteMax" [rows]="2" [showHelper]="true" [errors]="errorsOf(i, 'note')" [readOnly]="isReadOnly()" />
                  </ion-col>
                </ion-row>
              </ion-grid>
            </ion-card-content>
          </ion-card>
        }
      </form>
    }
  `,
})
export class JournalPlanForm {
  // inputs
  public readonly i18n = input.required<JournalI18n>();
  public formData = model.required<PlanFormModel>();
  public readonly geocode = input.required<PlanGeocode>();
  /** absent: no map button (the position is typed only) */
  public readonly pickPosition = input<PlanPositionPick | undefined>(undefined);
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly planForm = form(this.formData, (path) => validateVestTree(path, planValidations as any));
  private readonly validationResult = vestErrors(this.planForm);

  /** the caps the Vest suite enforces */
  protected readonly longNameLength = LONG_NAME_LENGTH;
  protected readonly noteMax = PLAN_NOTE_MAX;
  protected readonly latitudeMax = PLAN_LATITUDE_MAX;
  protected readonly longitudeMax = PLAN_LONGITUDE_MAX;

  protected readonly query = signal('');
  protected readonly searching = signal(false);
  protected readonly searchError = signal('');

  public constructor() {
    effect(() => this.valid.emit(this.planForm().valid()));
  }

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly stops = computed(() => this.formData()?.stops ?? []);
  protected readonly stopsErrors = computed(() => this.validationResult().getErrors('stops'));

  /** '' first: «not set» */
  protected readonly transportValues: ('' | TransportMode)[] = ['', ...TRANSPORT_MODES];
  protected readonly transportLabels = computed(() => {
    const byMode = transportLabelsOf(this.i18n());
    return this.transportValues.map((v) => (v === '' ? '–' : byMode[v]));
  });

  protected readonly searchI18n = computed(() => ({ name: 'search', label: this.i18n().plan_search(), placeholder: '', helper: '' } as TextInputI18n));
  protected readonly placeI18n = computed(() => ({ name: 'placeName', label: this.i18n().plan_place(), placeholder: '', helper: '' } as TextInputI18n));
  protected readonly latitudeI18n = computed(() => ({
    name: 'latitude', label: this.i18n().plan_latitude(), placeholder: '', helper: this.i18n().plan_position_hint(),
  } as NumberInputI18n));
  protected readonly longitudeI18n = computed(() => ({ name: 'longitude', label: this.i18n().plan_longitude(), placeholder: '', helper: '' } as NumberInputI18n));
  protected readonly fromI18n = computed(() => ({ name: 'startDate', label: this.i18n().plan_from(), placeholder: '' } as DateInputI18n));
  protected readonly toI18n = computed(() => ({ name: 'endDate', label: this.i18n().plan_to(), placeholder: '' } as DateInputI18n));
  protected readonly transportI18n = computed(() => ({ name: 'transport', label: this.i18n().transport_label(), helper: '' } as StringSelectI18n));
  protected readonly noteI18n = computed(() => ({
    name: 'note', label: this.i18n().plan_note(), placeholder: '', helper: this.i18n().plan_note_hint(),
  } as TextareaInputI18n));

  protected errorsOf(index: number, field: keyof PlannedStop): string[] {
    return this.validationResult().getErrors(`stops[${index}].${field}`);
  }

  /** Looks the place up and appends it as a new stop; offline or unknown places leave a hint and change nothing. */
  protected async addStop(): Promise<void> {
    const placeName = this.query().trim();
    if (!placeName || this.searching()) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.searchError.set(this.i18n().plan_offline());
      return;
    }
    this.searching.set(true);
    this.searchError.set('');
    try {
      const found = await this.geocode()(placeName);
      if (!found) {
        this.searchError.set(navigator.onLine === false ? this.i18n().plan_offline() : this.i18n().plan_not_found());
        return;
      }
      const stop: PlannedStop = { key: crypto.randomUUID(), placeName, latitude: found.lat, longitude: found.lng, startDate: '' };
      this.update((stops) => [...stops, stop]);
      this.query.set('');
    } finally {
      this.searching.set(false);
    }
  }

  /**
   * Appends the typed place without the search: its position stays empty, so the plan cannot be saved until the author
   * types it in (the error notes say so). Never a made-up default such as 0/0, which would save a point off Africa.
   */
  protected addManualStop(): void {
    const placeName = this.query().trim();
    if (!placeName) return;
    const stop = { key: crypto.randomUUID(), placeName, latitude: null, longitude: null, startDate: '' } as unknown as PlannedStop;
    this.update((stops) => [...stops, stop]);
    this.query.set('');
    this.searchError.set('');
  }

  protected move(index: number, by: -1 | 1): void {
    this.update((stops) => {
      const next = [...stops];
      const [stop] = next.splice(index, 1);
      next.splice(index + by, 0, stop);
      return next;
    });
  }

  protected remove(index: number): void {
    this.update((stops) => stops.filter((_, i) => i !== index));
  }

  protected onStopChange(index: number, field: 'placeName' | 'startDate' | 'endDate' | 'transport' | 'note', value: string): void {
    this.update((stops) => stops.map((s, i) => {
      if (i !== index) return s;
      const next: PlannedStop = { ...s };
      if (field === 'placeName' || field === 'startDate') next[field] = value;
      // optional fields: an emptied value is dropped, not stored as ''
      else if (value) (next as unknown as Record<string, string>)[field] = value;
      else delete next[field];
      return next;
    }));
  }

  /** Opens the map for a stop and takes the tapped point over; cancelling changes nothing. */
  protected async pick(index: number): Promise<void> {
    const pick = this.pickPosition();
    const stop = this.stops()[index];
    if (!pick || !stop || this.isReadOnly()) return;
    const others = this.stops().filter((s, i) => i !== index && isCoordinate(s.latitude, PLAN_LATITUDE_MAX) && isCoordinate(s.longitude, PLAN_LONGITUDE_MAX));
    const position = await pick(stop, others);
    if (!position) return;
    // matched by key: the list may have been reordered while the map was open
    this.update((stops) => stops.map((s) => (s.key === stop.key ? { ...s, latitude: position.lat, longitude: position.lng } : s)));
  }

  /** An emptied field arrives as null and is kept so: the suite then asks for the value instead of saving a wrong one. */
  protected onPositionChange(index: number, field: 'latitude' | 'longitude', value: number | null): void {
    this.update((stops) => stops.map((s, i) => (i === index ? { ...s, [field]: value } as PlannedStop : s)));
  }

  private update(change: (stops: PlannedStop[]) => PlannedStop[]): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, stops: change(vm.stops ?? []) }));
  }
}
