import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { ModelSelectService } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';

import { CongratsAccess, CongratsAccessForm } from '@okr/social-congrats-ui';
import { CONGRATS_I18N_KEYS } from '@okr/social-congrats-util';

/** The owner of a card decides who else may see it. */
@Component({
  selector: 'okr-congrats-access-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, CongratsAccessForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: i18n.access_title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      <okr-congrats-access-form [i18n]="i18n" [formData]="formData()" (formDataChange)="formData.set($event)"
        (dirty)="formDirty.set($event)" (personSelect)="selectPerson()" />
    </ion-content>
  `,
})
export class CongratsAccessModal {
  private readonly modalController = inject(ModalController);
  private readonly modelSelectService = inject(ModelSelectService);
  protected readonly i18n = inject(I18nService).translateAll(CONGRATS_I18N_KEYS);

  public readonly access = input.required<CongratsAccess>();

  protected readonly formDirty = signal(false);
  protected readonly formValid = signal(true); // every combination is allowed, also nobody
  protected readonly formData = linkedSignal(() => this.access());
  protected readonly showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.i18n.save() } as ChangeConfirmationI18n));

  protected async selectPerson(): Promise<void> {
    const avatar = await this.modelSelectService.selectPersonAvatar();
    if (!avatar?.key || this.formData().persons.some(p => p.key === avatar.key)) return;
    this.formDirty.set(true);
    this.formData.update(data => ({ ...data, persons: [...data.persons, avatar] }));
  }

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData(), 'confirm');
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(this.access());
  }
}
