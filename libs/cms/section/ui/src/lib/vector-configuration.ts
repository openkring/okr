import { Component, computed, input, linkedSignal, model, output, Signal } from '@angular/core';
import {
  IonButton, IonCard, IonCardContent, IonCardHeader, IonCardSubtitle, IonCardTitle, IonCol, IonGrid, IonIcon, IonNote, IonRow,
  IonSelect, IonSelectOption,
} from '@ionic/angular';

import { VectorConfig } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { Checkbox, CheckboxI18n, ErrorNote } from '@okr/shared-ui';
import { getFieldErrors, SectionErrors, VECTOR_FITS } from '@okr/cms-section-util';

interface VectorConfigI18n {
  vector_config_title:                Signal<string>;
  vector_config_subtitle:             Signal<string>;
  vector_config_pick:                 Signal<string>;
  vector_config_pickHelper:           Signal<string>;
  vector_config_unknown:              Signal<string>;
  vector_config_fit_label:            Signal<string>;
  vector_config_fit_helper:           Signal<string>;
  vector_config_fit_width:            Signal<string>;
  vector_config_fit_contain:          Signal<string>;
  vector_config_allowDownload_label:  Signal<string>;
  vector_config_allowDownload_helper: Signal<string>;
  vector_config_mismatch:             Signal<string>;
}

/** What the configuration knows of the chosen drawing; undefined while it loads or when none is chosen. */
export interface VectorDrawingInfo {
  /** false: the drawing is archived, gone or not readable for this user */
  found: boolean;
  name: string;
  roleNeeded: string;
}

type VectorFit = VectorConfig['fit'];

/**
 * Configuration of a vector section (spec 1.239 §8.1): the drawing (a selector — picking is the parent's job,
 * `drawingPickClicked`, so this stays presentational and the drawing libs stay out of the form's chunk), how it fits
 * the section and whether viewers may download it. Warns when the section is shown to more people than the drawing.
 */
@Component({
  selector: 'okr-vector-config',
  standalone: true,
  imports: [
    Checkbox, ErrorNote, SvgIconPipe,
    IonCard, IonCardHeader, IonCardTitle, IonCardSubtitle, IonCardContent, IonGrid, IonRow, IonCol, IonButton, IonIcon, IonNote,
    IonSelect, IonSelectOption,
  ],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    ion-note { display: block; }
    .warning { color: var(--ion-color-warning-shade); margin-top: 8px; }
  `],
  template: `
    <ion-card>
      <ion-card-header>
        <ion-card-title>{{ i18n().vector_config_title() }}</ion-card-title>
        <ion-card-subtitle>{{ i18n().vector_config_subtitle() }}</ion-card-subtitle>
      </ion-card-header>
      <ion-card-content>
        <ion-grid>
          <ion-row>
            <ion-col size="12">
              <ion-button fill="outline" [disabled]="readOnly()" (click)="drawingPickClicked.emit()">
                <ion-icon slot="start" src="{{ 'search' | svgIcon }}" />
                {{ drawingLabel() }}
              </ion-button>
              <ion-note>{{ i18n().vector_config_pickHelper() }}</ion-note>
              @if (drawingKey() && drawing()?.found === false) {
                <ion-note class="warning">{{ i18n().vector_config_unknown() }}</ion-note>
              }
              @if (mismatch()) {
                <ion-note class="warning">{{ i18n().vector_config_mismatch() }}</ion-note>
              }
              <okr-error-note [errors]="errorsFor('vector.drawingKey')" />
            </ion-col>
          </ion-row>
          <ion-row>
            <ion-col size="12" size-md="6">
              <ion-select [label]="i18n().vector_config_fit_label()" labelPlacement="stacked" interface="popover"
                          [value]="fit()" [disabled]="readOnly()"
                          (ionChange)="onFieldChange('fit', $event.detail.value)">
                @for (f of fits; track f) {
                  <ion-select-option [value]="f">{{ fitLabels()[f] }}</ion-select-option>
                }
              </ion-select>
              <ion-note>{{ i18n().vector_config_fit_helper() }}</ion-note>
              <okr-error-note [errors]="errorsFor('vector.fit')" />
            </ion-col>
            <ion-col size="12" size-md="6">
              <okr-checkbox [i18n]="allowDownloadI18n()" [checked]="allowDownload()" (checkedChange)="onFieldChange('allowDownload', $event)"
                            [showHelper]="true" [readOnly]="readOnly()" />
            </ion-col>
          </ion-row>
        </ion-grid>
      </ion-card-content>
    </ion-card>
  `,
})
export class VectorConfiguration {
  public formData = model.required<VectorConfig>();
  public readonly readOnly = input(true);
  public readonly i18n = input.required<VectorConfigI18n>();
  /** vest field name -> messages of the running section suite (see section.form.ts) */
  public readonly errors = input<SectionErrors>({});
  /** the chosen drawing as the parent read it; undefined while loading or when none is chosen */
  public readonly drawing = input<VectorDrawingInfo | undefined>(undefined);
  /** the section is shown to more people than the drawing (`roleMismatchWarning`) */
  public readonly mismatch = input(false);

  /** the parent opens the drawing picker */
  public readonly drawingPickClicked = output<void>();

  protected readonly fits = VECTOR_FITS;

  protected drawingKey = linkedSignal(() => this.formData().drawingKey ?? '');
  protected fit = linkedSignal<VectorFit>(() => this.formData().fit ?? 'width');
  protected allowDownload = linkedSignal(() => this.formData().allowDownload ?? false);

  /** «Zeichnung wählen» until one is chosen, then its name (never the name of a drawing the user cannot read) */
  protected drawingLabel = computed(() => {
    const drawing = this.drawing();
    return this.drawingKey() && drawing?.found && drawing.name ? drawing.name : this.i18n().vector_config_pick();
  });

  protected fitLabels = computed<Record<VectorFit, string>>(() => ({
    width: this.i18n().vector_config_fit_width(),
    contain: this.i18n().vector_config_fit_contain(),
  }));

  protected allowDownloadI18n = computed(() => ({
    name: 'allowDownload',
    label: this.i18n().vector_config_allowDownload_label(),
    helper: this.i18n().vector_config_allowDownload_helper(),
  } as CheckboxI18n));

  protected onFieldChange(field: keyof VectorConfig, value: unknown): void {
    this.formData.update((vm) => ({ ...vm, [field]: value }));
  }

  /** messages of a single field, for the inline <okr-error-note> */
  protected errorsFor(field: string): string[] {
    return getFieldErrors(this.errors(), field);
  }
}
