import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent } from '@ionic/angular';

import { UhuReportModel } from '@okr/shared-models';
import { ErrorNote, RadioGroup, TextareaInput } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean } from '@okr/shared-util-core';
import { UHU_REPORT_TEXT_MAX, UhuI18n, uhuReportValidations } from '@okr/social-uhu-util';

/** Reason and text of a report of a profile, request or rating. */
@Component({
  selector: 'okr-uhu-report-form',
  standalone: true,
  imports: [TextareaInput, RadioGroup, ErrorNote, IonCard, IonCardContent],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <okr-radio-group [i18n]="{ name: 'reason', label: i18n().report_reason() }" [stringList]="reasonList"
              [labels]="reasonLabels()" [selectedString]="reason()" (selectedStringChange)="onFieldChange('reason', $event)"
              [readOnly]="isReadOnly()" />
            <okr-textarea-input [i18n]="textI18n()" [value]="text()" (valueChange)="onFieldChange('text', $event)"
              [errors]="textErrors()" [maxLength]="textLength" [rows]="4" [readOnly]="isReadOnly()" />
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class UhuReportForm {
  // inputs
  public readonly i18n = input.required<UhuI18n>();
  public formData = model.required<UhuReportModel>();
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly reportForm = form(this.formData, (path) => validateVestTree(path, uhuReportValidations as any));
  private readonly validationResult = vestErrors(this.reportForm);

  constructor() {
    effect(() => this.valid.emit(this.reportForm().valid()));
  }

  /** kept in step with the cap the Vest suite enforces */
  protected readonly textLength = UHU_REPORT_TEXT_MAX;
  protected readonly reasonList = ['spam', 'rude', 'wrong', 'other'];

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly reason = computed(() => this.formData()?.reason ?? 'other');
  protected readonly text = computed(() => this.formData()?.text ?? '');
  protected readonly reasonLabels = computed(() => [
    this.i18n().report_reason_spam(), this.i18n().report_reason_rude(), this.i18n().report_reason_wrong(), this.i18n().report_reason_other(),
  ]);
  protected readonly textErrors = computed(() => this.validationResult().getErrors('text'));
  protected readonly textI18n = computed(() => ({ name: 'text', label: this.i18n().report_text(), placeholder: '' }));

  protected onFieldChange(fieldName: keyof UhuReportModel, fieldValue: string): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }) as UhuReportModel);
  }
}
