import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, IonItem, IonLabel, IonSpinner, ModalController, ToastController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay, showToast } from '@okr/shared-util-angular';
import { fill } from '@okr/shared-util-core';
import {
  defaultIsPublic, EXTERNAL_CALENDAR_ERROR_KEYS, EXTERNAL_CALENDAR_I18N_KEYS, externalCalendarErrorCode, isSubscribedWithoutEvents,
  type ExternalCalendarI18n, type ExternalCalendarOwner, type ExternalCalendarSubscribeData,
} from '@okr/calendar-calevent-util';
import { ExternalCalendarService } from '@okr/calendar-calevent-data-access';

import { ExternalCalendarSubscribeForm } from './external-calendar-subscribe.form';

/**
 * «Externen Kalender abonnieren» (spec 1.240 §3.2): header + change-confirmation + one form. Saving calls the
 * subscribe callable, which test-loads the feed before it creates anything; the modal stays open on an error so the
 * user can correct the address, and closes with `{ calendarKey }` once the calendar exists.
 */
@Component({
  selector: 'okr-external-calendar-subscribe-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, ExternalCalendarSubscribeForm, IonContent, IonItem, IonLabel, IonSpinner],
  template: `
    <okr-header [i18n]="{ title: i18n.title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (saveClicked)="save()" (cancelClicked)="cancel()" />
    }
    <ion-content class="ion-no-padding">
      @if (isSaving()) {
        <ion-item lines="none">
          <ion-spinner slot="start" name="dots" />
          <ion-label>{{ i18n.loading() }}</ion-label>
        </ion-item>
      }
      @if (formData(); as formData) {
        <okr-external-calendar-subscribe-form [formData]="formData" (formDataChange)="onFormDataChange($event)"
          [i18n]="i18n" [owners]="owners()" [readOnly]="isSaving()" [showForm]="showForm()"
          (dirty)="formDirty.set($event)" (valid)="formValid.set($event)" />
      }
    </ion-content>
  `,
})
export class ExternalCalendarSubscribeModal {
  private readonly modalController = inject(ModalController);
  private readonly toastController = inject(ToastController);
  private readonly externalCalendarService = inject(ExternalCalendarService);
  private readonly i18nService = inject(I18nService);
  protected readonly i18n = this.i18nService.translateAll(EXTERNAL_CALENDAR_I18N_KEYS) as ExternalCalendarI18n;
  private readonly errorTexts = this.i18nService.translateAll(EXTERNAL_CALENDAR_ERROR_KEYS);

  /** What the user may subscribe for (never empty: the opener refuses to open without an owner). */
  public readonly owners = input.required<ExternalCalendarOwner[]>();

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected showForm = signal(true);
  protected isSaving = signal(false);
  protected readonly formData = linkedSignal(() => this.initialData());
  protected showConfirmation = computed(() => this.formValid() && this.formDirty() && !this.isSaving());
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n.cancel(),
    save: this.i18n.save(),
  } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    if (this.isSaving()) return;
    this.isSaving.set(true);
    try {
      const result = await this.externalCalendarService.subscribe(this.formData());
      await showToast(this.toastController, fill(this.i18n.subscribed(), { count: result.written }));
      await dismissOverlay(this.modalController, { calendarKey: result.calendarKey }, 'confirm');
    } catch (err) {
      // the calendar exists already (the nightly run loads it): close, a second save would make a duplicate
      if (isSubscribedWithoutEvents(err)) {
        await showToast(this.toastController, this.i18n.subscribed_without_events());
        await dismissOverlay(this.modalController, null, 'cancel');
        return;
      }
      await showToast(this.toastController, this.errorTexts[externalCalendarErrorCode(err)]());
    } finally {
      this.isSaving.set(false);
    }
  }

  protected onFormDataChange(formData: ExternalCalendarSubscribeData): void {
    this.formData.set(formData);
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(this.initialData());
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);   // fresh form → clears stale Vest state
  }

  private initialData(): ExternalCalendarSubscribeData {
    const owner = this.owners()[0]?.key ?? '';
    return { url: '', name: '', owner, isPublic: defaultIsPublic(owner) };
  }
}

/**
 * Opens «Externen Kalender abonnieren» for the given owners (`'tenant'` / `'group.<key>'`). Resolves with the new
 * calendar's key, or `undefined` when the user closed the modal without subscribing.
 */
export async function showExternalCalendarSubscribe(
  modalController: ModalController,
  options: { owners: ExternalCalendarOwner[] },
): Promise<{ calendarKey: string } | undefined> {
  const modal = await modalController.create({
    component: ExternalCalendarSubscribeModal,
    componentProps: { owners: options.owners },
  });
  await modal.present();
  const { data, role } = await modal.onDidDismiss<{ calendarKey: string }>();
  return role === 'confirm' && data?.calendarKey ? data : undefined;
}
