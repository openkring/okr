import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import {
  IonButton, IonCard, IonCardContent, IonCol, IonGrid, IonIcon, IonItem, IonLabel, IonNote, IonRow, IonSegment, IonSegmentButton
} from '@ionic/angular';

import { ErrorNote, NumberInput, NumberInputI18n, RadioGroup, RadioGroupI18n } from '@okr/shared-ui';
import { SvgIconPipe } from '@okr/shared-pipes';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { getFullName } from '@okr/shared-util-core';

import {
  applyExportRules, MIN_EXPORT_YEAR, tripExportFileName, TripExportFormData, TripExportI18n, tripExportValidations
} from '@okr/trip-util';

/** What goes into the Logbuch export (spec 1.252 §4): period, list type, filters and file format. */
@Component({
  selector: 'okr-trip-export-form',
  standalone: true,
  imports: [
    SvgIconPipe, NumberInput, RadioGroup, ErrorNote,
    IonGrid, IonRow, IonCol, IonCard, IonCardContent, IonItem, IonLabel, IonNote, IonIcon, IonButton, IonSegment, IonSegmentButton
  ],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px;} }
    .file-name { overflow-wrap: anywhere; }
  `],
  template: `
    <!-- without this, Enter in the year field submits the form natively and reloads the app -->
    <form novalidate (submit)="$event.preventDefault()">
      <ion-card>
        <ion-card-content class="ion-no-padding">
          <ion-grid>
            <ion-row>
              <ion-col size="12">
                <ion-segment [value]="formData().period" (ionChange)="onPeriodChange($event.detail.value)">
                  <ion-segment-button value="year"><ion-label>{{ i18n().period_year() }}</ion-label></ion-segment-button>
                  <ion-segment-button value="comparison"><ion-label>{{ i18n().period_comparison() }}</ion-label></ion-segment-button>
                </ion-segment>
              </ion-col>
            </ion-row>
            @if (!isComparison()) {
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-number-input [i18n]="yearI18n()" [value]="formData().year" (valueChange)="patch({ year: $event })"
                    [integer]="true" [min]="minYear" [max]="currentYear()" [maxLength]="4" [readOnly]="false" />
                  <okr-error-note [errors]="yearErrors()" />
                </ion-col>
              </ion-row>
            }
            <ion-row>
              <ion-col size="12" size-md="6">
                <okr-radio-group [i18n]="listTypeI18n()" [stringList]="listTypes" [labels]="listTypeLabels()" [notes]="listTypeNotes()"
                  [disabledValues]="disabledListTypes()" [selectedString]="formData().listType"
                  (selectedStringChange)="onListTypeChange($event)" [readOnly]="false" />
              </ion-col>
              <ion-col size="12" size-md="6">
                <okr-radio-group [i18n]="formatI18n()" [stringList]="formats" [labels]="formatLabels()" [notes]="formatNotes()"
                  [disabledValues]="disabledFormats()" [selectedString]="formData().format"
                  (selectedStringChange)="onFormatChange($event)" [readOnly]="false" />
              </ion-col>
            </ion-row>
            <ion-row>
              <ion-col size="12">
                <ion-item lines="none">
                  <ion-icon slot="start" src="{{'boat' | svgIcon }}" />
                  <ion-label>{{ boatName() || i18n().all_boats() }}</ion-label>
                  <ion-button slot="end" fill="outline" (click)="boatSelectClicked.emit()">{{ i18n().select() }}</ion-button>
                  @if (formData().boat) {
                    <ion-button slot="end" fill="clear" [attr.aria-label]="i18n().clear()" (click)="patch({ boat: undefined })">
                      <ion-icon slot="icon-only" src="{{'cancel-circle' | svgIcon }}" />
                    </ion-button>
                  }
                </ion-item>
                <ion-item lines="none">
                  <ion-icon slot="start" src="{{'person' | svgIcon }}" />
                  <ion-label>{{ personName() || i18n().all_persons() }}</ion-label>
                  <ion-button slot="end" fill="outline" (click)="personSelectClicked.emit()">{{ i18n().select() }}</ion-button>
                  @if (formData().person) {
                    <ion-button slot="end" fill="clear" [attr.aria-label]="i18n().clear()" (click)="patch({ person: undefined })">
                      <ion-icon slot="icon-only" src="{{'cancel-circle' | svgIcon }}" />
                    </ion-button>
                  }
                </ion-item>
              </ion-col>
            </ion-row>
            @if (tripExportForm().valid()) {
              <ion-row>
                <ion-col size="12">
                  <ion-item lines="none">
                    <ion-note class="file-name">{{ i18n().file() }}: {{ fileName() }}</ion-note>
                  </ion-item>
                </ion-col>
              </ion-row>
            }
          </ion-grid>
        </ion-card-content>
      </ion-card>
    </form>
  `
})
export class TripExportForm {
  // inputs
  public formData = model.required<TripExportFormData>();
  public readonly i18n = input.required<TripExportI18n>();
  public readonly currentYear = input.required<number>();

  // outputs
  public readonly valid = output<boolean>();
  public readonly boatSelectClicked = output<void>();
  public readonly personSelectClicked = output<void>();

  // signal form — the suite needs the current year, which validateVestTree does not pass
  private readonly suiteWithYear = (data: TripExportFormData) => tripExportValidations(data, this.currentYear());
  protected readonly tripExportForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, this.suiteWithYear as any),
  );
  private readonly validationResult = vestErrors(this.tripExportForm);
  protected readonly yearErrors = computed(() => this.validationResult().getErrors('year'));

  constructor() {
    effect(() => this.valid.emit(this.tripExportForm().valid()));
  }

  protected readonly minYear = MIN_EXPORT_YEAR;
  protected readonly listTypes = ['boats', 'members', 'trips'];
  protected readonly formats = ['csv', 'json', 'png'];

  protected readonly isComparison = computed(() => this.formData().period === 'comparison');
  protected readonly fileName = computed(() => tripExportFileName(this.formData()));
  protected readonly boatName = computed(() => this.formData().boat?.name2 ?? '');
  protected readonly personName = computed(() => getFullName(this.formData().person?.name1, this.formData().person?.name2));

  protected readonly disabledListTypes = computed(() => this.isComparison() ? ['trips'] : []);
  protected readonly disabledFormats = computed(() => this.isComparison() ? [] : ['png']);
  protected readonly listTypeLabels = computed(() => [this.i18n().list_boats(), this.i18n().list_members(), this.i18n().list_trips()]);
  protected readonly formatLabels = computed(() => [this.i18n().format_csv(), this.i18n().format_json(), this.i18n().format_png()]);
  protected readonly listTypeNotes = computed(() => this.isComparison() ? ['', '', this.i18n().list_trips_hint()] : []);
  protected readonly formatNotes = computed(() => this.isComparison() ? [] : ['', '', this.i18n().format_png_hint()]);

  protected readonly yearI18n = computed(() => ({
    name: 'year', label: this.i18n().year(), placeholder: String(this.currentYear()), helper: ''
  } as NumberInputI18n));
  protected readonly listTypeI18n = computed(() => ({ name: 'listType', label: this.i18n().list_type() } as RadioGroupI18n));
  protected readonly formatI18n = computed(() => ({ name: 'format', label: this.i18n().format() } as RadioGroupI18n));

  protected onPeriodChange(value: unknown): void {
    this.patch({ period: value === 'comparison' ? 'comparison' : 'year' });
  }

  protected onListTypeChange(value: string): void {
    this.patch({ listType: value as TripExportFormData['listType'] });
  }

  protected onFormatChange(value: string): void {
    this.patch({ format: value as TripExportFormData['format'] });
  }

  protected patch(patch: Partial<TripExportFormData>): void {
    this.formData.update((data) => applyExportRules({ ...data, ...patch }));
  }
}
