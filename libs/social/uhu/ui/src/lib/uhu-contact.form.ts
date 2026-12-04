import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonNote, IonRow } from '@ionic/angular';

import { UhuRequestContact } from '@okr/shared-models';
import { ErrorNote, RadioGroup, TextInput, TextInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean } from '@okr/shared-util-core';
import { UHU_CONTACT_LABEL_MAX, UHU_CONTACT_MAX, UhuI18n, uhuContactValidations } from '@okr/social-uhu-util';

/** How the requester reaches the helper off-platform: by e-mail or an external messenger. */
@Component({
  selector: 'okr-uhu-contact-form',
  standalone: true,
  imports: [TextInput, RadioGroup, ErrorNote, IonCard, IonCardContent, IonGrid, IonRow, IonCol, IonNote],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} } .hint { display: block; padding: 8px 16px; }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-note class="hint">{{ i18n().contact_hint() }}</ion-note>
            <ion-grid>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-radio-group [i18n]="{ name: 'channel', label: i18n().contact_channel() }" [stringList]="channelList"
                    [labels]="channelLabels()" [selectedString]="channel()" (selectedStringChange)="onFieldChange('channel', $event)"
                    [readOnly]="isReadOnly()" />
                </ion-col>
                @if (channel() === 'external') {
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="labelI18n()" [value]="label()" (valueChange)="onFieldChange('label', $event)"
                      [maxLength]="labelLength" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="labelErrors()" />
                  </ion-col>
                }
              </ion-row>
              <ion-row>
                <ion-col size="12">
                  <okr-text-input [i18n]="contactI18n()" [value]="helperContact()" (valueChange)="onFieldChange('helperContact', $event)"
                    [autofocus]="true" [maxLength]="contactLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="contactErrors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class UhuContactForm {
  // inputs
  public readonly i18n = input.required<UhuI18n>();
  public formData = model.required<UhuRequestContact>();
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly contactForm = form(this.formData, (path) => validateVestTree(path, uhuContactValidations as any));
  private readonly validationResult = vestErrors(this.contactForm);

  constructor() {
    effect(() => this.valid.emit(this.contactForm().valid()));
  }

  /** kept in step with the caps the Vest suite enforces */
  protected readonly contactLength = UHU_CONTACT_MAX;
  protected readonly labelLength = UHU_CONTACT_LABEL_MAX;
  protected readonly channelList = ['email', 'external'];

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly channel = computed(() => this.formData()?.channel ?? 'email');
  protected readonly label = computed(() => this.formData()?.label ?? '');
  protected readonly helperContact = computed(() => this.formData()?.helperContact ?? '');
  protected readonly channelLabels = computed(() => [this.i18n().channel_email(), this.i18n().channel_external()]);
  protected readonly contactErrors = computed(() => this.validationResult().getErrors('helperContact'));
  protected readonly labelErrors = computed(() => this.validationResult().getErrors('label'));

  protected readonly contactI18n = computed(() => ({
    name: 'helperContact', label: this.i18n().contact_text(), placeholder: '', helper: '',
  } as TextInputI18n));
  protected readonly labelI18n = computed(() => ({
    name: 'label', label: this.i18n().contact_label(), placeholder: '', helper: '',
  } as TextInputI18n));

  protected onFieldChange(fieldName: keyof UhuRequestContact, fieldValue: string): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }) as UhuRequestContact);
  }
}
