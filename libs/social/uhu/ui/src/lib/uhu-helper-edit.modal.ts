import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { UhuHelperModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { normalizeHelper, UHU_I18N_KEYS, UhuI18n } from '@okr/social-uhu-util';

import { UhuHelperForm } from './uhu-helper.form';

/** «Mein Helferprofil» (spec 1.188 §14.6), one level at a time. Dismisses with the edited `UhuHelperModel` and role 'confirm'. */
@Component({
  selector: 'okr-uhu-helper-edit-modal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Header, ChangeConfirmation, UhuHelperForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: title() || i18n.my_profile() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-uhu-helper-form
          [formData]="formData"
          (formDataChange)="onFormDataChange($event)"
          [i18n]="i18n"
          [topics]="topics()"
          [topicLabels]="topicLabels()"
          [showForm]="showForm()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `,
})
export class UhuHelperEditModal {
  private readonly modalController = inject(ModalController);
  protected readonly i18n = inject(I18nService).translateAll(UHU_I18N_KEYS) as UhuI18n;

  public readonly helper = input.required<UhuHelperModel>();
  /** which profile this is: «Allgemein (alle Vereine)» or «In unserem Verein»; '' = «Mein Helferprofil» */
  public readonly title = input('');
  public readonly topics = input<string[]>([]);
  public readonly topicLabels = input<string[]>([]);

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected readonly formData = linkedSignal<UhuHelperModel>(() => normalizeHelper(this.helper()));
  protected showForm = signal(true);

  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.i18n.save() } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData(), 'confirm');
  }

  protected onFormDataChange(formData: UhuHelperModel): void {
    this.formData.set(formData);
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(normalizeHelper(this.helper()));
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0); // fresh form clears stale Vest state
  }
}
