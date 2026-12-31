import { Component, computed, DestroyRef, inject, input, linkedSignal, signal } from '@angular/core';
import { AlertController, IonContent, IonItem, IonLabel, IonSpinner, ModalController, ToastController } from '@ionic/angular';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { AbsenceModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay, notify, showToast } from '@okr/shared-util-angular';
import { escapeHtml, fill, getAvatarName, warn } from '@okr/shared-util-core';

import { AbsenceService } from '@okr/relationship-absence-data-access';
import { AbsenceForm } from '@okr/relationship-absence-ui';
import {
  ABSENCE_I18N_KEYS, AbsenceFormModel, AbsenceI18n, applyAbsenceForm, declineDateText, DeclineItem, DeclinePlan, isOwnAbsence, toAbsenceForm,
} from '@okr/relationship-absence-util';

import { AbsenceDeclineChoice, AbsenceDeclineModal } from './absence-decline.modal';
import { AbsenceDeclineService } from './absence-decline.service';

/**
 * Enters or changes an absence and, when asked, declines the signed-in person's events of these days. Saves it itself
 * and dismisses with the saved absence (role 'confirm'); without a connection or after a failed write it stays open.
 *
 * It can be closed at any time, so a write that never settles traps nobody. Once saving has begun, `save()` runs to its
 * end without the modal: what the person confirmed is still declined, and they still see the result.
 *
 * Lives in the feature lib because it injects the data-access service. `AbsenceStore` is not injected here: it opens
 * this modal, importing it back would be circular.
 */
@Component({
  selector: 'okr-absence-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, AbsenceForm, IonContent, IonItem, IonLabel, IonSpinner],
  template: `
    <okr-header [i18n]="{ title: title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      <okr-absence-form
        [formData]="formData()"
        (formDataChange)="onFormDataChange($event)"
        [i18n]="i18n"
        [isNew]="isCreating()"
        [today]="today()"
        [canDecline]="canDecline()"
        [personName]="personName()"
        [readOnly]="isSaving()"
        [showForm]="showForm()"
        (dirty)="formDirty.set($event)"
        (valid)="formValid.set($event)"
      />
      @if (busyText(); as text) {
        <ion-item lines="none">
          <ion-spinner slot="start" name="dots" />
          <ion-label class="ion-text-wrap">{{ text }}</ion-label>
        </ion-item>
      }
    </ion-content>
  `,
})
export class AbsenceEditModal {
  private readonly modalController = inject(ModalController);
  private readonly toastController = inject(ToastController);
  private readonly alertController = inject(AlertController);
  private readonly destroyRef = inject(DestroyRef);
  private readonly appStore = inject(AppStore);
  private readonly absenceService = inject(AbsenceService);
  private readonly declineService = inject(AbsenceDeclineService);
  protected readonly i18n = inject(I18nService).translateAll(ABSENCE_I18N_KEYS) as AbsenceI18n;

  // inputs
  public readonly absence = input.required<AbsenceModel>();
  public readonly isNew = input.required<boolean>();
  /** offers to decline the events; only for the signed-in person's own absence */
  public readonly canDecline = input.required<boolean>();

  // signals
  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected formData = linkedSignal(() => toAbsenceForm(this.absence()));
  protected showForm = signal(true);
  protected isSaving = signal(false);
  /** set once the absence is saved while the modal is still open: from then on it is changed, never created again */
  private readonly stored = signal<AbsenceModel | undefined>(undefined);
  private readonly busy = signal<'' | 'searching' | 'declining'>('');

  // derived
  private readonly current = computed(() => this.stored() ?? this.absence());
  protected readonly isCreating = computed(() => this.isNew() && !this.stored());
  protected readonly today = this.absenceService.today;
  /** who is away, unless it is the signed-in person */
  protected readonly personName = computed(() =>
    isOwnAbsence(this.absence(), this.appStore.currentUser()) ? '' : getAvatarName(this.absence().person));
  protected readonly title = computed(() => this.isCreating() ? this.i18n.add() : this.i18n.edit());
  protected readonly busyText = computed(() => {
    const busy = this.busy();
    if (!busy) return '';
    return busy === 'searching' ? this.i18n.decline_searching() : this.i18n.decline_running();
  });
  protected readonly showConfirmation = computed(() => this.formValid() && this.formDirty() && !this.isSaving());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.title() } as ChangeConfirmationI18n));

  /******************************* actions *************************************** */
  public async save(): Promise<void> {
    if (this.isSaving()) return;
    this.isSaving.set(true);
    let saved: AbsenceModel | undefined;
    try {
      if (await this.isOffline()) return;
      const form = this.formData();
      const user = this.appStore.currentUser();

      // nothing is written before the person has chosen
      let plan: DeclinePlan | undefined;
      const foundAt = Date.now();
      let choice: AbsenceDeclineChoice | undefined;
      if (user?.personKey && this.canDecline() && form.declineEvents) {
        plan = await this.findEvents(user.personKey, form);
        if (!plan) return;
        if (!isEmpty(plan)) {
          choice = await this.preview(plan);
          if (!choice || await this.isOffline()) return;
        }
      }

      // from here on closing the modal stops nothing
      const savingSince = Date.now();
      const absence = applyAbsenceForm(this.current(), form);
      const okey = this.isCreating()
        ? await this.absenceService.create(absence, this.i18n.save_error())
        : await this.absenceService.update(absence, this.i18n.save_error());
      if (!okey) return; // the service has shown save_error
      saved = { ...absence, okey };
      let failed: DeclineItem[] = [];
      if (plan && user && choice === 'decline') {
        this.busy.set('declining');
        failed = await this.declineService.declineConfirmed(
          { items: plan.open, from: form.fromDate, to: form.toDate, foundAt, savingSince }, user);
        this.busy.set('');
      }

      // closed meanwhile: a dismiss would hit whatever is open now
      if (!this.destroyRef.destroyed) await dismissOverlay(this.modalController, saved, 'confirm');
      if (plan && isEmpty(plan)) await showToast(this.toastController, this.i18n.declined_none());
      if (plan && choice === 'decline') await this.showResult(plan.open.length, failed);
    } finally {
      // still open, although saved: show what is stored now, without a save bar
      if (saved && !this.destroyRef.destroyed) {
        this.stored.set(saved);
        this.cancel();
      }
      this.busy.set('');
      this.isSaving.set(false);
    }
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(toAbsenceForm(this.current()));
    // re-mount the form so its field state (touched, error notes) starts fresh
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }

  protected onFormDataChange(formData: AbsenceFormModel): void {
    this.formData.set(formData);
  }

  /** Offline, Firestore would keep the write waiting and never answer. */
  private async isOffline(): Promise<boolean> {
    if (navigator.onLine !== false) return false;
    await showToast(this.toastController, this.i18n.save_offline());
    return true;
  }

  /** undefined when the events could not be read (the person is told) or the modal was closed meanwhile */
  private async findEvents(personKey: string, form: AbsenceFormModel): Promise<DeclinePlan | undefined> {
    this.busy.set('searching');
    try {
      const plan = await this.declineService.find(personKey, form.fromDate, form.toDate);
      return this.destroyRef.destroyed ? undefined : plan;
    } catch (ex) {
      warn(`AbsenceEditModal.findEvents: ${ex}`);
      if (!this.destroyRef.destroyed) await showToast(this.toastController, this.i18n.save_error());
      return undefined;
    } finally {
      this.busy.set('');
    }
  }

  private async preview(plan: DeclinePlan): Promise<AbsenceDeclineChoice | undefined> {
    const modal = await this.modalController.create({ component: AbsenceDeclineModal, componentProps: { plan } });
    await modal.present();
    // not onWillDismiss: until the leave animation is over, a dismiss of the editor would hit the preview
    const { data } = await modal.onDidDismiss<AbsenceDeclineChoice | null>();
    return data ?? undefined;
  }

  private async showResult(count: number, failed: DeclineItem[]): Promise<void> {
    if (failed.length === 0) {
      await showToast(this.toastController, count === 1 ? this.i18n.declined_one() : fill(this.i18n.declined(), { count }));
      return;
    }
    // Ionic renders alert messages as HTML, and the names come from Firestore
    const lines = failed.map(({ event }) => escapeHtml(`${event.name}, ${declineDateText(event)}`));
    await notify(this.alertController, this.i18n.details_title(),
      `${escapeHtml(this.i18n.decline_failed())}<br><br>${lines.join('<br>')}`, this.i18n.ok());
  }
}

function isEmpty(plan: DeclinePlan): boolean {
  return plan.open.length + plan.locked.length + plan.organising.length === 0;
}
