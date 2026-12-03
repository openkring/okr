import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonButton, IonCard, IonCardContent, IonIcon, IonNote } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { ErrorNote, TextareaInput } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean } from '@okr/shared-util-core';
import { UHU_RATING_TEXT_MAX, UhuI18n, uhuRatingValidations } from '@okr/social-uhu-util';

/** Stars (1..5) and an optional comment. */
export interface UhuRatingFormModel {
  stars: number;
  text: string;
}

@Component({
  selector: 'okr-uhu-rating-form',
  standalone: true,
  imports: [TextareaInput, ErrorNote, IonCard, IonCardContent, IonButton, IonIcon, IonNote, SvgIconPipe],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px;} }
    .hint { display: block; padding: 8px 16px; }
    .stars { display: flex; align-items: center; padding: 0 8px; }
    .stars ion-icon { font-size: 28px; }
  `],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-note class="hint">{{ i18n().rating_hint() }}</ion-note>
            <div class="stars" role="group" [attr.aria-label]="i18n().rating_stars()">
              @for (n of starValues; track n) {
                <ion-button fill="clear" color="warning" [disabled]="isReadOnly()" (click)="onFieldChange('stars', n)"
                  [attr.aria-label]="n + ' ' + i18n().rating_stars()">
                  <ion-icon slot="icon-only" src="{{ (n <= stars() ? 'star' : 'star-outline') | svgIcon }}" />
                </ion-button>
              }
            </div>
            <okr-error-note [errors]="starsErrors()" />
            <okr-textarea-input [i18n]="textI18n()" [value]="text()" (valueChange)="onFieldChange('text', $event)"
              [errors]="textErrors()" [maxLength]="textLength" [rows]="4" [readOnly]="isReadOnly()" />
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class UhuRatingForm {
  // inputs
  public readonly i18n = input.required<UhuI18n>();
  public formData = model.required<UhuRatingFormModel>();
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly ratingForm = form(this.formData, (path) => validateVestTree(path, uhuRatingValidations as any));
  private readonly validationResult = vestErrors(this.ratingForm);

  constructor() {
    effect(() => this.valid.emit(this.ratingForm().valid()));
  }

  /** kept in step with the cap the Vest suite enforces */
  protected readonly textLength = UHU_RATING_TEXT_MAX;
  protected readonly starValues = [1, 2, 3, 4, 5];

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly stars = computed(() => this.formData()?.stars ?? 0);
  protected readonly text = computed(() => this.formData()?.text ?? '');
  protected readonly starsErrors = computed(() => this.validationResult().getErrors('stars'));
  protected readonly textErrors = computed(() => this.validationResult().getErrors('text'));
  protected readonly textI18n = computed(() => ({ name: 'text', label: this.i18n().rating_text(), placeholder: '' }));

  protected onFieldChange(fieldName: keyof UhuRatingFormModel, fieldValue: string | number): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }
}
