import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent } from '@ionic/angular';

import { TextareaInput } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean } from '@okr/shared-util-core';
import { UHU_REVIEW_NOTE_MAX, UhuI18n, UhuReviewNote, uhuReviewNoteValidations } from '@okr/social-uhu-util';

/** The moderator's reason when returning a submitted library entry to its author (spec 1.188 Q4). */
@Component({
  selector: 'okr-uhu-reject-form',
  standalone: true,
  imports: [TextareaInput, IonCard, IonCardContent],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <okr-textarea-input [i18n]="noteI18n()" [value]="note()" (valueChange)="onFieldChange('note', $event)"
              [errors]="noteErrors()" [maxLength]="noteLength" [rows]="5" [readOnly]="isReadOnly()" />
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class UhuRejectForm {
  // inputs
  public readonly i18n = input.required<UhuI18n>();
  public formData = model.required<UhuReviewNote>();
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly rejectForm = form(this.formData, (path) => validateVestTree(path, uhuReviewNoteValidations as any));
  private readonly validationResult = vestErrors(this.rejectForm);

  constructor() {
    effect(() => this.valid.emit(this.rejectForm().valid()));
  }

  /** kept in step with the cap the Vest suite enforces */
  protected readonly noteLength = UHU_REVIEW_NOTE_MAX;

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly note = computed(() => this.formData()?.note ?? '');
  protected readonly noteErrors = computed(() => this.validationResult().getErrors('note'));
  protected readonly noteI18n = computed(() => ({ name: 'note', label: this.i18n().moderation_reject_note(), placeholder: '' }));

  protected onFieldChange(fieldName: keyof UhuReviewNote, fieldValue: string): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }
}
