import { Component, computed, inject, input, linkedSignal, signal } from "@angular/core";
import { IonContent } from "@ionic/angular";

import { FirebaseUserModel, UserModel } from "@okr/shared-models";
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from "@okr/shared-ui";
import { EditorSaveRun } from "@okr/shared-util-angular";
import { hasRole, removeUndefinedFields } from "@okr/shared-util-core";

import { FbuserForm } from "@okr/user-ui";
import { I18nService } from "@okr/shared-i18n";
import { USER_I18N_KEYS, UserI18n } from "@okr/user-util";

@Component({
  selector: 'okr-fbuser-edit-modal',
  standalone: true,
  imports: [
    Header, ChangeConfirmation, FbuserForm,
    IonContent
  ],
  template: `
    <okr-header [i18n]="{ title: i18n.fbuser_title() }" [isModal]="true" [showCloseButton]="!saveRun.isLocked()" />
    @if(showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
      } 
    <ion-content>
      <okr-fbuser-form
        [i18n]="i18n"
        [formData]="formData()"
        (formDataChange)="onFormDataChange($event)"
        [currentUser]="currentUser()"
        [readOnly]="isReadOnly()"
        (dirty)="formDirty.set($event)"
        (valid)="formValid.set($event)"
      />
    </ion-content>
  `
})
export class FbuserEditModal {
  // the i18n only — not the UserStore, whose three callables would load again for every modal
  protected readonly i18n = inject(I18nService).translateAll(USER_I18N_KEYS) as UserI18n;

  // inputs
  public fbuser = input.required<FirebaseUserModel>();
  public currentUser = input.required<UserModel | undefined>();
  /** saves the login; `false` (refused or cancelled) keeps the modal open with the input */
  public readonly saveLogin = input.required<(fbuser: FirebaseUserModel) => Promise<boolean>>();
  protected readonly readOnly = computed(() => !hasRole('admin', this.currentUser()));

  // signals
  protected readonly saveRun = new EditorSaveRun();
  protected formDirty = signal(false);
  protected formValid = signal(false);
  public formData = linkedSignal(() => Object.assign(new FirebaseUserModel(), removeUndefinedFields(this.fbuser() as unknown as Record<string, unknown>)));

  // derived
  protected readonly isReadOnly = computed(() => this.readOnly() || this.saveRun.isSaving());
  protected showConfirmation = computed(() => this.formValid() && this.formDirty() && !this.saveRun.isSaving());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.i18n.save()} as ChangeConfirmationI18n));

  /******************************* actions *************************************** */
  public async save(): Promise<void> {
    await this.saveRun.run(() => this.saveLogin()(this.formData()));
  }

  public async cancel(): Promise<void> {
    this.formDirty.set(false);
    this.formData.set(this.fbuser());  // reset the form
  }

  protected onFormDataChange(formData: FirebaseUserModel): void {
    this.formData.set(formData);
  }
}
