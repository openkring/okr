import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { UhuReportModel, UhuReportTarget } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { UHU_I18N_KEYS, UhuI18n } from '@okr/social-uhu-util';

import { UhuReportForm } from './uhu-report.form';

/** Reports a profile, request or rating. Dismisses with `{ reason, text }` and role 'confirm'. */
@Component({
  selector: 'okr-uhu-report-modal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Header, ChangeConfirmation, UhuReportForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: i18n.report_title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" [showCancel]="formDirty()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-uhu-report-form
          [formData]="formData"
          (formDataChange)="onFormDataChange($event)"
          [i18n]="i18n"
          [showForm]="showForm()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `,
})
export class UhuReportModal {
  private readonly modalController = inject(ModalController);
  protected readonly i18n = inject(I18nService).translateAll(UHU_I18N_KEYS) as UhuI18n;

  public readonly target = input<UhuReportTarget>('helper');
  public readonly targetKey = input('');

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected readonly formData = linkedSignal<UhuReportModel>(() => this.newReport());
  protected showForm = signal(true);

  // opens prefilled with a valid choice (reason «Anderes», no text), so the bar shows from the start
  protected showConfirmation = computed(() => this.formValid());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.i18n.action_report() } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    const { reason, text } = this.formData();
    await dismissOverlay(this.modalController, { reason, text: text.trim() }, 'confirm');
  }

  protected onFormDataChange(formData: UhuReportModel): void {
    this.formData.set(formData);
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(this.newReport());
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }

  private newReport(): UhuReportModel {
    return Object.assign(new UhuReportModel(), { target: this.target(), targetKey: this.targetKey() });
  }
}
