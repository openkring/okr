import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { UhuChannel, UhuRequestModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { UHU_I18N_KEYS, UhuI18n } from '@okr/social-uhu-util';

import { UhuRequestForm } from './uhu-request.form';

/** A request for help (spec 1.188 §14.3). Dismisses with the edited `UhuRequestModel` and role 'confirm'. */
@Component({
  selector: 'okr-uhu-request-edit-modal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Header, ChangeConfirmation, UhuRequestForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: i18n.request_title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-uhu-request-form
          [formData]="formData"
          (formDataChange)="onFormDataChange($event)"
          [i18n]="i18n"
          [topics]="topics()"
          [topicLabels]="topicLabels()"
          [helperChannels]="helperChannels()"
          [requesterTenantId]="requesterTenantId()"
          [showForm]="showForm()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `,
})
export class UhuRequestEditModal {
  private readonly modalController = inject(ModalController);
  protected readonly i18n = inject(I18nService).translateAll(UHU_I18N_KEYS) as UhuI18n;

  public readonly request = input.required<UhuRequestModel>();
  public readonly topics = input<string[]>([]);
  public readonly topicLabels = input<string[]>([]);
  public readonly helperChannels = input<UhuChannel[]>(['chat']);
  public readonly requesterTenantId = input('');

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected readonly formData = linkedSignal<UhuRequestModel>(() => structuredClone(this.request()));
  protected showForm = signal(true);

  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.i18n.send_request() } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData(), 'confirm');
  }

  protected onFormDataChange(formData: UhuRequestModel): void {
    this.formData.set(formData);
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(structuredClone(this.request()));
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0); // fresh form clears stale Vest state
  }
}
