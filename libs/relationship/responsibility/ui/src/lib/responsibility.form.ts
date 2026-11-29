import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonCol, IonGrid, IonItem, IonLabel, IonNote, IonRow, IonText, IonToggle } from '@ionic/angular';
import { DEFAULT_DATE, DEFAULT_EMAIL, EMAIL_LENGTH, WORD_LENGTH } from '@okr/shared-constants';
import { MailAliasModel, ResponsibilityModel, RoleName, UserModel } from '@okr/shared-models';
import { ButtonCopy, ButtonCopyI18n, DateInput, DateInputI18n, EmailInput, EmailInputI18n, ErrorNote, TextInput, TextInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { fill, getAvatarName, hasRole, slugLocalPart, splitAddress } from '@okr/shared-util-core';

import { isDelegateActive, responsibilityValidations, ResponsibilityI18n } from '@okr/relationship-responsibility-util';
import { LowercaseWordMask } from '@okr/shared-config';

@Component({
  selector: 'okr-responsibility-form',
  standalone: true,
  imports: [
    TextInput, DateInput, ButtonCopy, ErrorNote, EmailInput,
    IonGrid, IonRow, IonCol, IonCard, IonCardHeader, IonCardTitle, IonCardContent,
    IonItem, IonLabel, IonButton, IonText, IonToggle, IonNote
  ],
  template: `
    <form novalidate>

      <!-- Responsible -->
      <ion-card class="ion-no-padding">
        <ion-card-header>
          <ion-card-title>{{ i18n().card_main() }}</ion-card-title>
        </ion-card-header>
        <ion-card-content class="ion-no-padding">
          <ion-grid>
            <ion-row>
             <ion-col size="12" size-md="6">
                @if(isNew()) {
                  <okr-text-input [i18n]="okeyI18n()" [value]="okey()" (valueChange)="onFieldChange('okey', $event)" [mask]="mask" [showHelper]=true [readOnly]="false" />
                } @else {
                  <ion-item lines="none">
                    <ion-label>ID: {{ okey() }}</ion-label>
                    <okr-button-copy [i18n]="buttonCopyI18n()" [value]="okey()" />
                  </ion-item>
                }                                     
              </ion-col>
              <ion-col size="12" size-md="6">
                <okr-text-input [i18n]="nameI18n()" [value]="name()" (valueChange)="onFieldChange('name', $event)" [copyable]="true" [readOnly]="false" />
                <okr-error-note [errors]="nameErrors()" />
              </ion-col>
              <ion-col size="12" size-md="6">
                <okr-email [i18n]="emailI18n()" [value]="email()" (valueChange)="onFieldChange('email', $event)" [maxLength]="emailLength" [readOnly]="false" />
                <okr-error-note [errors]="emailErrors()" [params]="aliasErrorParams()" />
              </ion-col>
              @if (emailDomain()) {
                <ion-col size="12">
                  <ion-item lines="none">
                    <ion-toggle [checked]="hasManagedAlias()" (ionChange)="onAliasToggle($event.detail.checked)" labelPlacement="start">
                      {{ i18n().alias_label() }}
                      <br /><ion-note color="medium">{{ i18n().alias_helper() }}</ion-note>
                    </ion-toggle>
                  </ion-item>
                  @if (aliasStateText(); as stateText) {
                    <ion-item lines="none">
                      <ion-text [color]="aliasStateColor()">{{ stateText }}</ion-text>
                      @if (showResend()) {
                        <ion-button slot="end" fill="clear" [disabled]="resending()" (click)="resendConfirmation.emit()">{{ i18n().alias_resend() }}</ion-button>
                      }
                    </ion-item>
                  }
                </ion-col>
              }
            </ion-row>
            <ion-row>
              <ion-col size="12">
                <ion-item lines="none">
                  <ion-label>{{ parentName() || i18n().no_parent() }}</ion-label>
                  <ion-button slot="end" fill="clear" (click)="selectParent.emit()">{{ i18n().select_action() }}</ion-button>
                </ion-item>
              </ion-col>
            </ion-row>
          </ion-grid>
        </ion-card-content>
      </ion-card>

      <!-- Responsible -->
      <ion-card class="ion-no-padding">
        <ion-card-header>
          <ion-card-title>{{ i18n().card_person() }}</ion-card-title>
        </ion-card-header>
        <ion-card-content class="ion-no-padding">
          <ion-grid>
            <ion-row>
              <ion-col size="12">
                <ion-item lines="none">
                  <ion-label>{{ responsibleName() }}</ion-label>
                  <ion-button slot="end" fill="clear" (click)="selectResponsible.emit()">{{ i18n().select_action() }}</ion-button>
                </ion-item>
              </ion-col>
              <ion-col size="12" size-md="6">
                <okr-date-input [i18n]="validFromI18n()" [storeDate]="validFrom()" (storeDateChange)="onFieldChange('validFrom', $event)" [locale]="locale()" [readOnly]="false" />
                <okr-error-note [errors]="validFromErrors()" />
              </ion-col>
              <ion-col size="12" size-md="6">
                <okr-date-input [i18n]="validToI18n()" [storeDate]="validTo()" (storeDateChange)="onFieldChange('validTo', $event)" [locale]="locale()" [readOnly]="false" />
                <okr-error-note [errors]="validToErrors()" />
              </ion-col>
            </ion-row>
          </ion-grid>
        </ion-card-content>
      </ion-card>

      <!-- Delegation -->
      <ion-card>
        <ion-card-header>
          <ion-card-title>{{ i18n().card_delegate() }}</ion-card-title>
        </ion-card-header>
        <ion-card-content class="ion-no-padding">
          <ion-grid>
            <ion-row>
              <ion-col size="12">
                <ion-item lines="none">
                  <ion-label>{{ delegateName() }}</ion-label>
                  <ion-button slot="end" fill="clear" (click)="selectDelegate.emit()">{{ i18n().select_action() }}</ion-button>
                  @if(formData().delegateAvatar) {
                    <ion-button slot="end" fill="clear" color="danger" (click)="clearDelegate.emit()">{{ i18n().remove() }}</ion-button>
                  }
                </ion-item>
              </ion-col>
              @if(formData().delegateAvatar) {
                <ion-col size="12" size-md="6">
                  <okr-date-input [i18n]="delegateValidFromI18n()" [storeDate]="delegateValidFrom()" (storeDateChange)="onFieldChange('delegateValidFrom', $event)" [locale]="locale()" [readOnly]="false" />
                  <okr-error-note [errors]="delegateValidFromErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-date-input [i18n]="delegateValidToI18n()" [storeDate]="delegateValidTo()" (storeDateChange)="onFieldChange('delegateValidTo', $event)" [locale]="locale()" [readOnly]="false" />
                  <okr-error-note [errors]="delegateValidToErrors()" />
                </ion-col>
                @if(delegateExpired()) {
                  <ion-row>
                    <ion-col>
                      <ion-item lines="none">
                        <ion-text color="medium">{{ i18n().delegate_expired() }}</ion-text>
                      </ion-item>
                    </ion-col>
                  </ion-row>
                }
              }
            </ion-row>
          </ion-grid>
        </ion-card-content>
      </ion-card>
    </form>
  `
})
export class ResponsibilityForm {
  // i18n
  public readonly i18n = input.required<ResponsibilityI18n>();
  protected readonly buttonCopyI18n = computed(() => ({ copy_conf: this.i18n().copy_conf() } as ButtonCopyI18n));
  protected okeyI18n = computed(() => ({ name: 'okey', label: this.i18n().okey_label(), placeholder: this.i18n().okey_placeholder(), helper: this.i18n().okey_helper() } as TextInputI18n));
  protected nameI18n = computed(() => ({ name: 'name', label: this.i18n().name_label(), placeholder: this.i18n().name_placeholder(), helper: this.i18n().name_helper() } as TextInputI18n));
  protected emailI18n = computed(() => ({ name: 'email', label: this.i18n().email_label(), placeholder: this.i18n().email_placeholder(), helper: this.i18n().email_helper() } as EmailInputI18n));
  protected validFromI18n = computed(() => ({ name: 'validFrom', label: this.i18n().validFrom_label(), placeholder: this.i18n().validFrom_placeholder(), helper: this.i18n().validFrom_helper() } as DateInputI18n));
  protected validToI18n = computed(() => ({ name: 'validTo', label: this.i18n().validTo_label(), placeholder: this.i18n().validTo_placeholder(), helper: this.i18n().validTo_helper() } as DateInputI18n));
  protected delegateValidFromI18n = computed(() => ({ name: 'delegateValidFrom', label: this.i18n().delegateValidFrom_label(), placeholder: this.i18n().delegateValidFrom_placeholder(), helper: this.i18n().delegateValidFrom_helper() } as DateInputI18n));
  protected delegateValidToI18n = computed(() => ({ name: 'delegateValidTo', label: this.i18n().delegateValidTo_label(), placeholder: this.i18n().delegateValidTo_placeholder(), helper: this.i18n().delegateValidTo_helper() } as DateInputI18n));

  // inputs
  public formData = model.required<ResponsibilityModel>();
  public readonly currentUser = input<UserModel | undefined>();
  public readonly tenantId = input.required<string>();
  public readonly isNew = input(false);
  public readonly locale = input.required<string>();

  // signals
  public readonly parentName = input('');

  /** the club's mail domain; empty hides the managed-alias toggle (tenant without mail hosting) */
  public readonly emailDomain = input('');
  /** addresses the tenant's other responsibilities already use as managed alias */
  public readonly takenAddresses = input<string[]>([]);
  /** sync state written by the Cloud Function; undefined until the first sync */
  public readonly mailAlias = input<MailAliasModel | undefined>();
  /** first name of whoever currently holds the role (delegate while active, else responsible) */
  public readonly holderName = input('');
  /** true while a resend runs; disables the button */
  public readonly resending = input(false);

  public valid = output<boolean>();
  public dirty = output<boolean>();
  public selectParent = output<void>();
  public selectResponsible = output<void>();
  public selectDelegate = output<void>();
  public clearDelegate = output<void>();
  public resendConfirmation = output<void>();

  // The suite needs the tenant, which validateVestTree does not pass — so the bridge
  // calls it through a closure that adds it.
  private readonly suiteWithContext = (model: ResponsibilityModel) =>
    responsibilityValidations(model, this.tenantId(), this.emailDomain(), this.takenAddresses());
  protected readonly responsibilityForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, this.suiteWithContext as any));

  // per-field errors for the notes under each field
  private readonly validationResult = vestErrors(this.responsibilityForm);
  protected delegateValidFromErrors = computed(() => this.validationResult().getErrors('delegateValidFrom'));
  protected delegateValidToErrors = computed(() => this.validationResult().getErrors('delegateValidTo'));
  protected validFromErrors = computed(() => this.validationResult().getErrors('validFrom'));
  protected validToErrors = computed(() => this.validationResult().getErrors('validTo'));
  protected nameErrors = computed(() => this.validationResult().getErrors('name'));
  protected emailErrors = computed(() => this.validationResult().getErrors('email'));
  protected okeyErrors = computed(() => this.validationResult().getErrors('okey'));

  // fields
  protected okey = computed(() => this.formData().okey ?? '');
  protected name = computed(() => this.formData().name ?? '');
  protected email = computed(() => this.formData().email ?? DEFAULT_EMAIL);
  protected validFrom = computed(() => this.formData().validFrom ?? DEFAULT_DATE);
  protected validTo = computed(() => this.formData().validTo ?? DEFAULT_DATE);
  protected delegateValidFrom = computed(() => this.formData().delegateValidFrom ?? DEFAULT_DATE);
  protected delegateValidTo = computed(() => this.formData().delegateValidTo ?? DEFAULT_DATE);
  protected responsibleName = computed(() => getAvatarName(this.formData().responsibleAvatar) || this.i18n().responsible_unset());
  protected delegateName = computed(() => getAvatarName(this.formData().delegateAvatar) || this.i18n().delegate_unset());
  protected delegateExpired = computed(() => !isDelegateActive(this.formData()));

  // managed mail alias
  protected hasManagedAlias = computed(() => this.formData().hasManagedAlias ?? false);
  protected readonly aliasErrorParams = computed(() => ({ domain: this.emailDomain() }));
  /** `error` values the function writes; anything but these three reads as a provider problem */
  protected readonly aliasStateText = computed(() => {
    const row = this.mailAlias();
    if (!this.hasManagedAlias() || !row) return '';
    const i18n = this.i18n();
    switch (row.state) {
      case 'pending': return i18n.alias_state_pending();
      case 'active': return i18n.alias_state_active();
      case 'unconfirmed': return fill(i18n.alias_state_unconfirmed(), { name: this.holderName() });
      case 'error':
        if (row.error === 'no-target') {
          const name = this.holderName();
          return name ? fill(i18n.alias_error_noTarget(), { name }) : i18n.alias_error_noHolder();
        }
        if (row.error === 'address-taken') return i18n.alias_error_taken();
        return i18n.alias_error_provider();   // 'provider', 'no-mail-hosting' and any unknown value; errorDetail is never shown
      default: return '';
    }
  });
  protected readonly aliasStateColor = computed(() => this.mailAlias()?.state === 'error' ? 'danger' : 'medium');
  protected readonly showResend = computed(() => this.hasManagedAlias() && this.mailAlias()?.state === 'unconfirmed');

  // passing constants to template
  protected mask = LowercaseWordMask;
  protected readonly maxWordLength = WORD_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly emailLength = EMAIL_LENGTH;

  constructor() {
    effect(() => this.valid.emit(this.responsibilityForm().valid()));
  }

  /******************************* actions *************************************** */
  protected onFieldChange(fieldName: string, fieldValue: string | number | boolean | undefined): void {
    if (fieldName === 'okey') {
      fieldValue = (fieldValue as string).toLowerCase();
    }
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
    this.dirty.emit(true);
  }

  /** Switching on proposes `<slug of the name>@<club domain>` unless the address is already on the club domain. */
  protected onAliasToggle(checked: boolean): void {
    if (checked === this.hasManagedAlias()) return;   // ionChange also fires for programmatic changes
    const domain = this.emailDomain();
    this.formData.update((vm) => {
      const next = { ...vm, hasManagedAlias: checked } as ResponsibilityModel;
      if (checked && domain && splitAddress((vm.email ?? '').trim()).domain.toLowerCase() !== domain.toLowerCase()) {
        next.email = [slugLocalPart(vm.name ?? ''), domain].join('@');   // an empty slug leaves only the domain after the at-sign, so the local-part error shows
      }
      return next;
    });
    this.dirty.emit(true);
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }
}
