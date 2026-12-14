import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, IonNote, ModalController } from '@ionic/angular';

import { LocationModel, UserModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { coerceBoolean, safeStructuredClone } from '@okr/shared-util-core';

import { isSharedPlace } from '@okr/location-util';
import { LocationForm } from '@okr/location-ui';
import { LocationHierarchy } from './location-hierarchy';
import { dismissOverlay } from '@okr/shared-util-angular';
import { LocationStore } from './location.store';


@Component({
  selector: 'okr-location-edit-modal',
  standalone: true,
  imports: [
    Header, ChangeConfirmation, LocationForm, LocationHierarchy,
    IonContent, IonNote
  ],
  providers: [LocationStore],
  template: `
    <okr-header [i18n]="{ title: headerTitle() }" [isModal]="true" />
    @if(showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
      }
    <ion-content>
      @if (isShared()) {
        <ion-note class="ion-padding" color="medium">{{ store.i18n.shared_note() }}</ion-note>
        <okr-location-hierarchy
          [location]="current()"
          [i18n]="{ path: store.i18n.shared_path(), children: store.i18n.shared_children() }"
          (placeSelected)="current.set($event)"
        />
      }
      @if(formData(); as formData) {
        <okr-location-form
          [formData]="formData"
          (formDataChange)="onFormDataChange($event)"
          [currentUser]="currentUser()"
          [types]="types()"
          [allTags]="tags()"
          [tenantId]="tenantId()"
          [readOnly]="isReadOnly()"
          [i18n]="store.i18n"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `
})
export class LocationEditModal {
  private readonly modalController = inject(ModalController);
  protected readonly store = inject(LocationStore);

  // inputs
  public location = input.required<LocationModel>();
  public currentUser = input<UserModel | undefined>();
  public readOnly = input(true);
  /** a pre-filled, not yet saved location: the change-confirmation shows at once */
  public isNew = input(false);
  /** a shared place is read-only for every user, operators included; the note says why */
  /** the place shown: the input, or the one picked in the breadcrumb / children list of a shared place */
  protected current = linkedSignal(() => this.location());
  protected isShared = computed(() => { const l = this.current(); return !!l?.tenants && isSharedPlace(l); });
  protected isReadOnly = computed(() => coerceBoolean(this.readOnly()) || this.isShared() || this.current() !== this.location());

  // signals
  protected formDirty = linkedSignal(() => coerceBoolean(this.isNew()));
  protected formValid = signal(false);
  public formData = linkedSignal(() => safeStructuredClone(this.current()));
  protected showForm = signal(true);

  // derived
  protected headerTitle = computed(() => this.store.getTitleLabel(this.isReadOnly(), this.current().okey));
  protected tags = computed(() => this.store.getTags());
  protected types = computed(() => this.store.getTypes());
  protected tenantId = computed(() => this.store.tenantId());
  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.store.i18n.cancel(), save: this.store.i18n.save()} as ChangeConfirmationI18n));

 /******************************* actions *************************************** */
  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData(), 'confirm');  
  }

  public async cancel(): Promise<void> {
    this.formDirty.set(false);
    this.formData.set(safeStructuredClone(this.current()));  // reset the form
    // re-mount the form so its field state (touched, error notes) starts fresh
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }

  protected onFormDataChange(formData: LocationModel): void {
    this.formData.set(formData);
  }
}
