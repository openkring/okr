import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent } from '@ionic/angular';

import { TextareaInput, TextInputI18n } from '@okr/shared-ui';
import { coerceBoolean } from '@okr/shared-util-core';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import {
  SECURITY_NOTE_LENGTH, SecurityEventNoteFormModel, SecurityEventPageI18n, securityEventNoteValidations,
} from '@okr/security-event-util';

/** The note of a security event's case history (spec 1.228 §6.2). The parent modal drives saving. */
@Component({
  selector: 'okr-security-event-note-form',
  standalone: true,
  imports: [TextareaInput, IonCard, IonCardContent],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <okr-textarea-input [i18n]="noteI18n()" [value]="note()"
              (valueChange)="onFieldChange('note', $event)"
              [maxLength]="noteLength" [rows]="5" [errors]="noteErrors()" [readOnly]="isReadOnly()" />
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class SecurityEventNoteForm {
  // inputs
  public readonly i18n = input.required<SecurityEventPageI18n>();
  public formData = model.required<SecurityEventNoteFormModel>();
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly noteForm = form(this.formData, (path) => validateVestTree(path, securityEventNoteValidations as any));
  private readonly validationResult = vestErrors(this.noteForm);

  constructor() {
    effect(() => this.valid.emit(this.noteForm().valid()));
  }

  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly noteLength = SECURITY_NOTE_LENGTH;

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly note = computed(() => this.formData()?.note ?? '');
  protected readonly noteErrors = computed(() => this.validationResult().getErrors('note'));
  protected readonly noteI18n = computed(() => ({
    name: 'note',
    label: this.i18n().note_label(),
    placeholder: this.i18n().note_placeholder(),
  } as TextInputI18n));

  protected onFieldChange(fieldName: keyof SecurityEventNoteFormModel, fieldValue: string): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }
}
