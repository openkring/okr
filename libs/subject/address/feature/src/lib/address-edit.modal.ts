import { Component, computed, inject, input, linkedSignal, signal } from "@angular/core";
import { IonContent, ModalController } from "@ionic/angular";

import { AddressModel, CategoryListModel, UserModel } from "@okr/shared-models";
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from "@okr/shared-ui";
import { coerceBoolean, safeStructuredClone } from "@okr/shared-util-core";
import { I18nService } from "@okr/shared-i18n";

import { AddressForm } from "@okr/subject-address-ui";
import { ADDRESSES_I18N_KEYS, AddressesI18n, isOwnAddress, isSharedRow } from "@okr/subject-address-util";
import { dismissOverlay } from '@okr/shared-util-angular';
import { AppStore } from '@okr/shared-feature';

@Component({
  selector: 'okr-address-edit-modal',
  standalone: true,
  imports: [
    AddressForm, Header, ChangeConfirmation,
    IonContent
  ],
  template: `
    <okr-header [i18n]="{ title: headerTitle() }" [isModal]="true" />
    @if(showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if(currentUser(); as currentUser) {
        @if(formData(); as formData) {
          <okr-address-form
            [i18n]="i18n"
            [formData]="formData"
            (formDataChange)="onFormDataChange($event)"
            [currentUser]="currentUser"
            [readOnly]="isReadOnly()"
            [showForm]="showForm()"
            [allTags]="allTags()"
            [addressChannels]="addressChannels()"
            [addressUsages]="addressUsages()"
            [tenantId]="tenantId()"
            [sharedHint]="sharedHint()"
            (dirty)="formDirty.set($event)"
            (valid)="formValid.set($event)"
          />
        }
      }
    </ion-content>
  `
})
export class AddressEditModal {
  private readonly modalController = inject(ModalController);
  protected readonly i18n = inject(I18nService).translateAll(ADDRESSES_I18N_KEYS) as AddressesI18n;

  // inputs
  public address = input.required<AddressModel>();
  public currentUser = input<UserModel | undefined>();
  public tags = input<string>('');
  /** When set, the tag vocabulary is read live, so a value added via «Werte bearbeiten» validates at once. */
  public tagModel = input<string>('');
  private readonly appStore = inject(AppStore);
  protected readonly allTags = computed(() => this.tagModel() ? this.appStore.getTags(this.tagModel()) : this.tags());
  public readonly addressChannels = input.required<CategoryListModel>();
  public readonly addressUsages = input.required<CategoryListModel>();
  public tenantId = input.required<string>();
  public readOnly = input.required<boolean>();
  protected isReadOnly = computed(() => coerceBoolean(this.readOnly()));

  // signals
  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected formData = linkedSignal(() => safeStructuredClone(this.address()));
  protected showForm = signal(true);

  // derived signals
  protected readonly headerTitle = computed(() => this.getTitleLabel(this.isReadOnly(), this.address().okey));
  /** Shown when other tenants hold this row too: an edit or delete forks it for this tenant only. */
  protected readonly sharedHint = computed(() => {
    const address = this.address();
    return isSharedRow(address, this.tenantId()) && !isOwnAddress(address, this.currentUser()) ? this.i18n.shared_row_hint() : '';
  });
  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.i18n.save()} as ChangeConfirmationI18n));

  /******************************* actions *************************************** */
  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData(), 'confirm');
  }

  public async cancel(): Promise<void> {
    this.formDirty.set(false);
    this.formData.set(safeStructuredClone(this.address()));  // reset the form
    // re-mount the form so its field state (touched, error notes) starts fresh
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }

  protected onFormDataChange(formData: AddressModel): void {
    this.formData.set(formData);
  }

  protected getTitleLabel(readOnly: boolean, key: string): string {
    if (this.readOnly()) {
      return this.i18n.view_label();
    }
    if (key.length > 0) {
      return this.i18n.update_label();
    } else {
      return this.i18n.create_label();
    }
  }
}
