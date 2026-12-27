import { Component, computed, inject, input, model, signal, viewChild } from '@angular/core';
import { IonInput, IonItem, IonNote } from '@ionic/angular';

import { AutoComplete, InputMode, INT_LENGTH } from '@okr/shared-constants';
import { coerceBoolean } from '@okr/shared-util-core';
import { HelperVisibility } from '@okr/shared-util-angular';

import { ButtonCopy, ButtonCopyI18n } from './button-copy';
import { SkipClearTab } from './skip-clear-tab.directive';

export interface NumberInputI18n {
  name: string;
  label: string;
  placeholder: string;
  helper: string;
  copy_conf?: string;
}

@Component({
  selector: 'okr-number-input',
  standalone: true,
  imports: [
    SkipClearTab,
    IonItem, IonInput, IonNote,
    ButtonCopy
  ],
  styles: [`ion-item.helper { --min-height: 0; }`],
  template: `
  <ion-item lines="none">
    <ion-input
      #input
      type="number"
      (ionFocus)="onFocus()"
      (ionBlur)="onBlur()"
      [min]="min()"
      [max]="max()"
      [name]="i18n().name"
      [step]="step()"
      [value]="shownValue()"
      (ionInput)="onValueChange(toNumber($event.detail.value))"
      (keydown)="onKeyDown($event)"
      labelPlacement="floating"
      label="{{i18n().label}}"
      placeholder="{{i18n().placeholder}}"
      [inputMode]="effectiveInputMode()"
      [counter]="!isReadOnly()"
      [maxlength]="maxLength()"
      [autocomplete]="autocomplete()"
      [clearInput]="shouldClearInput()"
      [readonly]="isReadOnly()"
    />
    @if (isCopyable()) {
      <okr-button-copy [i18n]="buttonCopyI18n()" [value]="value()" tabindex="-1" />
    }
  </ion-item>
  @if(shouldShowHelper()) {
    <ion-item lines="none" class="helper">
      <ion-note>{{i18n().helper}}</ion-note>
    </ion-item>
  }
  `
})
export class NumberInput {
  private readonly helperVisibility = inject(HelperVisibility);
  // inputs
  public value = model.required<number>();
  public i18n = input.required<NumberInputI18n>();
  public readOnly = input.required<boolean>();
  public maxLength = input(INT_LENGTH);
  public showHelper = input(false);
  public autocomplete = input<AutoComplete>('off');
  public copyable = input(false);
  public inputMode = input<InputMode>('decimal');
  public clearInput = input(true);
  public min = input<number>();
  public max = input<number>();
  /**
   * true: whole numbers only — the fraction keys are blocked, step is 1 and any value that
   * still arrives (paste, spinner, autofill) is truncated before it reaches the model.
   */
  public integer = input(false);
  /**
   * true (default): focusing selects the current value, so typing replaces it instead of
   * appending to it — a field showing 0 would otherwise turn into '03' when you type a 3.
   * Pass false where a user is expected to extend the existing number rather than retype it.
   */
  public selectOnFocus = input(true);

  // view children
  private readonly inputRef = viewChild.required<IonInput>('input');

  /**
   * true while the user has emptied the field. Most forms bind `model.x ?? DEFAULT` or turn null into 0, so the
   * default would come back at once and the user could never delete a number to type another one.
   * Until something is typed or the field loses the focus, it stays empty whatever the form sends back.
   */
  private readonly isCleared = signal(false);
  protected readonly shownValue = computed<number | null>(() => this.isCleared() ? null : this.value());

  // coerced boolean inputs
  protected isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected shouldShowHelper = computed(() => this.helperVisibility.showHelpers() && coerceBoolean(this.showHelper()));
  protected isCopyable = computed(() => coerceBoolean(this.copyable()));
  protected shouldClearInput = computed(() => coerceBoolean(this.clearInput()));
  protected readonly buttonCopyI18n = computed(() => ({ copy_conf: this.i18n().copy_conf } as ButtonCopyI18n));
  protected isInteger = computed(() => coerceBoolean(this.integer()));
  protected step = computed(() => this.isInteger() ? '1' : 'any');
  // an integer field asks for the digits-only keypad on mobile, where '.' is not even offered
  protected effectiveInputMode = computed<InputMode>(() => this.isInteger() ? 'numeric' : this.inputMode());

  /** as the number value accessor of ngModel did: an empty field is null, anything else parseFloat */
  protected toNumber(raw: string | null | undefined): number | null {
    return raw === '' || raw == null ? null : parseFloat(raw);
  }

  protected onValueChange(value: number | null): void {
    this.isCleared.set(value === null);
    // an emptied field yields null, as it always did under ngModel (the model type says number)
    this.value.set((this.isInteger() && value != null ? Math.trunc(value) : value) as number);
  }

  /** Blocks the keys that would turn the value into a fraction or an exponent notation. */
  protected onKeyDown(event: KeyboardEvent): void {
    if (this.isInteger() && ['.', ',', 'e', 'E'].includes(event.key)) event.preventDefault();
  }

  /** the field shows the value of the form again, e.g. the default that now applies */
  protected onBlur(): void {
    this.isCleared.set(false);
  }

  protected async onFocus(): Promise<void> {
    if (!coerceBoolean(this.selectOnFocus())) return;
    const el = await this.inputRef().getInputElement();
    el.select();
  }
}
