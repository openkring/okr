import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonNote, IonRow } from '@ionic/angular';

import { DESCRIPTION_LENGTH } from '@okr/shared-constants';
import { PresentationEasing, PresentationStop, PresentationTransition } from '@okr/shared-models';
import { Checkbox, CheckboxI18n, ErrorNote, NumberInput, NumberInputI18n, StringSelect, StringSelectI18n, TextareaInput, TextareaInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean } from '@okr/shared-util-core';

import {
  MAX_STOP_DURATION_MS, MAX_STOP_DWELL_MS, PRESENTATION_EASINGS, PRESENTATION_TRANSITIONS, PresentationI18n, presentationStopValidations,
} from '@okr/instruments-presentation-util';

/** The i18n key of each transition value (explicit: never built by concatenating the value). */
const TRANSITION_LABEL_KEYS: Record<PresentationTransition, keyof PresentationI18n> = {
  fly: 'transition_fly',
  cut: 'transition_cut',
  fade: 'transition_fade',
  pan: 'transition_pan',
};

/** The i18n key of each easing value — the stored 'ease-in-out' maps to `easing_easeInOut`. */
const EASING_LABEL_KEYS: Record<PresentationEasing, keyof PresentationI18n> = {
  'linear': 'easing_linear',
  'ease-in-out': 'easing_easeInOut',
};

/**
 * One stop of the path: the leg that leads into it (transition, duration, easing, via overview),
 * how long it stays in automatic mode, and the presenter notes. What the stop frames is set on the
 * canvas. Edits a cloned copy of one stop; the parent modal saves.
 */
@Component({
  selector: 'okr-presentation-stop-form',
  standalone: true,
  imports: [StringSelect, NumberInput, Checkbox, TextareaInput, ErrorNote, IonGrid, IonRow, IonCol, IonCard, IonCardContent, IonNote],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    .notes-hint { display: block; margin: 0 16px 16px; font-size: 13px; }
  `],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-string-select [i18n]="transitionI18n()" [selectedString]="transition()" (selectedStringChange)="onFieldChange('transition', $event)"
                    [stringList]="transitions" [labels]="transitionLabels()" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="transitionErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-string-select [i18n]="easingI18n()" [selectedString]="easing()" (selectedStringChange)="onFieldChange('easing', $event)"
                    [stringList]="easings" [labels]="easingLabels()" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="easingErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-number-input [i18n]="durationMsI18n()" [value]="durationMs()" (valueChange)="onFieldChange('durationMs', $event)"
                    [integer]="true" [min]="0" [max]="maxDurationMs" [showHelper]="true" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="durationMsErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-number-input [i18n]="dwellMsI18n()" [value]="dwellMs()" (valueChange)="onFieldChange('dwellMs', $event)"
                    [integer]="true" [min]="0" [max]="maxDwellMs" [showHelper]="true" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="dwellMsErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12">
                  <okr-checkbox [i18n]="viaOverviewI18n()" [checked]="viaOverview()" (checkedChange)="onFieldChange('viaOverview', $event)"
                    [toggle]="true" [showHelper]="true" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="viaOverviewErrors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>

        <okr-textarea-input variant="card" [i18n]="notesI18n()" [value]="notes()" (valueChange)="onFieldChange('notes', $event)"
          [maxLength]="descriptionLength" [readOnly]="isReadOnly()" [errors]="notesErrors()" />
        <!-- always visible (not a helper the user can switch off): published notes are readable by every member -->
        <ion-note class="notes-hint">{{ i18n().stopNotes_helper() }}</ion-note>
      </form>
    }
  `,
})
export class PresentationStopForm {
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly descriptionLength = DESCRIPTION_LENGTH;
  /** kept in step with the ranges the Vest suite enforces on these fields */
  protected readonly maxDurationMs = MAX_STOP_DURATION_MS;
  protected readonly maxDwellMs = MAX_STOP_DWELL_MS;
  protected readonly transitions: string[] = PRESENTATION_TRANSITIONS;
  protected readonly easings: string[] = PRESENTATION_EASINGS;

  public readonly i18n = input.required<PresentationI18n>();
  public formData = model.required<PresentationStop>();
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  protected readonly stopForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, presentationStopValidations as any));

  // per-field errors for the notes under each field, read off the same run as the form's validity
  private readonly validationResult = vestErrors(this.stopForm);
  protected readonly transitionErrors = computed(() => this.validationResult().getErrors('transition'));
  protected readonly easingErrors = computed(() => this.validationResult().getErrors('easing'));
  protected readonly durationMsErrors = computed(() => this.validationResult().getErrors('durationMs'));
  protected readonly dwellMsErrors = computed(() => this.validationResult().getErrors('dwellMs'));
  protected readonly viaOverviewErrors = computed(() => this.validationResult().getErrors('viaOverview'));
  protected readonly notesErrors = computed(() => this.validationResult().getErrors('notes'));

  constructor() {
    effect(() => this.valid.emit(this.stopForm().valid()));
  }

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly transition = computed(() => this.formData()?.transition ?? 'fly');
  protected readonly easing = computed(() => this.formData()?.easing ?? 'ease-in-out');
  protected readonly durationMs = computed(() => this.formData()?.durationMs ?? 0);
  protected readonly dwellMs = computed(() => this.formData()?.dwellMs ?? 0);
  protected readonly viaOverview = computed(() => this.formData()?.viaOverview === true);
  protected readonly notes = computed(() => this.formData()?.notes ?? '');

  protected readonly transitionLabels = computed(() => PRESENTATION_TRANSITIONS.map(t => this.i18n()[TRANSITION_LABEL_KEYS[t]]()));
  protected readonly easingLabels = computed(() => PRESENTATION_EASINGS.map(e => this.i18n()[EASING_LABEL_KEYS[e]]()));

  protected readonly transitionI18n = computed((): StringSelectI18n => ({ name: 'transition', label: this.i18n().stopTransition_label() }));
  protected readonly easingI18n = computed((): StringSelectI18n => ({ name: 'easing', label: this.i18n().stopEasing_label() }));

  protected readonly durationMsI18n = computed((): NumberInputI18n => ({
    name: 'durationMs', label: this.i18n().stopDurationMs_label(), placeholder: '', helper: this.i18n().stopDurationMs_helper(),
  }));

  protected readonly dwellMsI18n = computed((): NumberInputI18n => ({
    name: 'dwellMs', label: this.i18n().stopDwellMs_label(), placeholder: '', helper: this.i18n().stopDwellMs_helper(),
  }));

  protected readonly viaOverviewI18n = computed((): CheckboxI18n => ({
    name: 'viaOverview', label: this.i18n().stopViaOverview_label(), helper: this.i18n().stopViaOverview_helper(),
  }));

  protected readonly notesI18n = computed((): TextareaInputI18n => ({
    name: 'notes', label: this.i18n().stopNotes_label(), placeholder: this.i18n().stopNotes_placeholder(),
  }));

  protected onFieldChange(fieldName: 'transition' | 'easing' | 'durationMs' | 'dwellMs' | 'viaOverview' | 'notes', fieldValue: string | number | boolean): void {
    this.dirty.emit(true);
    this.formData.update((stop) => ({ ...stop, [fieldName]: fieldValue }));
  }
}
