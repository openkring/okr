import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { PlannedStop } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { JournalI18n, PlanFormModel } from '@okr/travel-journal-util';

import { JournalPlanForm, PlanGeocode } from './journal-plan.form';

const NO_GEOCODE: PlanGeocode = async () => undefined;

/** «Reiseplan bearbeiten» (1.234): dismisses with the edited PlannedStop[] and role 'confirm'. */
@Component({
  selector: 'okr-journal-plan-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, JournalPlanForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: i18n().plan_title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-journal-plan-form
          [formData]="formData"
          (formDataChange)="formData$.set($event)"
          [i18n]="i18n()"
          [geocode]="geocode()"
          [showForm]="showForm()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `,
})
export class JournalPlanEditModal {
  private readonly modalController = inject(ModalController);

  public readonly plan = input<PlannedStop[]>([]);
  public readonly geocode = input<PlanGeocode>(NO_GEOCODE);
  public readonly i18n = input.required<JournalI18n>();

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected readonly formData$ = linkedSignal<PlanFormModel>(() => ({ stops: this.plan().map((s) => ({ ...s })) }));
  protected readonly formData = this.formData$.asReadonly();
  protected showForm = signal(true);

  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n().cancel(),
    save: this.i18n().save(),
  } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData().stops, 'confirm');
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData$.set({ stops: this.plan().map((s) => ({ ...s })) });
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0); // fresh form → clears stale Vest state
  }
}
