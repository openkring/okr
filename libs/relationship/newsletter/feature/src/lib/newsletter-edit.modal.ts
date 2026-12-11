import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { AVATAR_INFO_SHAPE, AvatarInfo, GroupModel, PersonModelName, UserModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { coerceBoolean, isPerson, safeStructuredClone } from '@okr/shared-util-core';
import { PersonSelectModal, PersonSelectResult } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';

import { NewsletterForm } from '@okr/relationship-newsletter-ui';
import { NEWSLETTER_I18N_KEYS, NewsletterI18n } from '@okr/relationship-newsletter-util';

/**
 * Creates or edits a newsletter (spec 1.213 §5.3): header, change-confirmation and the newsletter form.
 * Dismisses with the edited newsletter and the role `confirm`; the caller saves it through `saveNewsletter`.
 * In `feature` (not `ui`) because picking an admin opens the `PersonSelectModal` of `shared-feature`.
 */
@Component({
  selector: 'okr-newsletter-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, NewsletterForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: headerTitle() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (saveClicked)="save()" (cancelClicked)="cancel()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-newsletter-form [formData]="formData" (formDataChange)="onFormDataChange($event)"
          [i18n]="i18n" [currentUser]="currentUser()" [readOnly]="isReadOnly()" [showForm]="showForm()"
          (selectPerson)="selectPerson()"
          (dirty)="formDirty.set($event)" (valid)="formValid.set($event)" />
      }
    </ion-content>
  `,
})
export class NewsletterEditModal {
  private readonly modalController = inject(ModalController);
  protected readonly i18n = inject(I18nService).translateAll(NEWSLETTER_I18N_KEYS) as NewsletterI18n;

  // inputs
  public readonly newsletter = input.required<GroupModel>();
  public readonly currentUser = input<UserModel | undefined>();
  public readonly tenantId = input.required<string>();
  public readonly readOnly = input(false);
  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));

  // state
  protected readonly formDirty = signal(false);
  protected readonly formValid = signal(false);
  protected readonly showForm = signal(true);
  public readonly formData = linkedSignal<GroupModel>(() => this.copy());

  // derived
  protected readonly headerTitle = computed(() => this.newsletter().okey ? this.i18n.edit_title() : this.i18n.create());
  protected readonly showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.i18n.save() } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData(), 'confirm');
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(this.copy());
    // re-mount the form so its validation state starts fresh
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }

  private copy(): GroupModel {
    return safeStructuredClone(this.newsletter()) ?? { ...this.newsletter() };
  }

  protected onFormDataChange(formData: GroupModel): void {
    this.formData.set(formData);
  }

  /** Adds a person of the tenant as admin of the newsletter. */
  protected async selectPerson(): Promise<void> {
    const modal = await this.modalController.create({
      component: PersonSelectModal,
      cssClass: ['modal-narrow', 'modal-fixed-height'],
      componentProps: { selectedTag: '', currentUser: this.currentUser() },
    });
    await modal.present();
    const { data: result, role } = await modal.onWillDismiss<PersonSelectResult>();
    const person = result?.kind === 'predefined' ? result.person : undefined;
    if (role !== 'confirm' || !person || !isPerson(person, this.tenantId())) return;
    if ((this.formData().admins ?? []).some((a) => a.key === person.okey)) return;
    const admin: AvatarInfo = {
      ...AVATAR_INFO_SHAPE,
      key: person.okey ?? '',
      name1: person.firstName ?? '',
      name2: person.lastName ?? '',
      type: person.gender ?? '',
      modelType: PersonModelName,
    };
    this.formData.update((vm) => ({ ...vm, admins: [...(vm.admins ?? []), admin] }));
    this.formDirty.set(true);
  }
}
