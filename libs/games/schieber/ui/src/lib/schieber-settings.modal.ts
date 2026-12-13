import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonButton, IonContent, ModalController } from '@ionic/angular';

import { SchieberI18n, SchieberSettings } from '@okr/games-schieber-util';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';

import { SchieberSettingsForm } from './schieber-settings.form';

/**
 * Schieber settings. Dismisses with the edited settings and role 'confirm', or with role 'invite'
 * when «Mit Partner spielen» is chosen (a secondary action, not a save).
 */
@Component({
  selector: 'okr-schieber-settings-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, IonContent, IonButton, SchieberSettingsForm],
  template: `
    <okr-header [i18n]="{ title: i18n().settings_title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (saveClicked)="save()" (cancelClicked)="cancel()" />
    }
    <ion-content class="ion-no-padding">
      <okr-schieber-settings-form [formData]="formData()" (formDataChange)="formData.set($event)" [i18n]="i18n()"
        [showForm]="showForm()" (dirty)="formDirty.set($event)" (valid)="formValid.set($event)" />
      @if (canInvite()) {
        <ion-button expand="block" fill="outline" class="ion-margin" (click)="invite()">{{ i18n().with_partner() }}</ion-button>
      }
    </ion-content>
  `,
})
export class SchieberSettingsModal {
  private readonly modalController = inject(ModalController);

  public readonly i18n = input.required<SchieberI18n>();
  public readonly settings = input.required<SchieberSettings>();
  /** «Mit Partner spielen» is offered while no live game runs */
  public readonly canInvite = input(true);

  protected readonly formDirty = signal(false);
  protected readonly formValid = signal(false);
  protected readonly formData = linkedSignal(() => ({ ...this.settings() }));
  protected readonly showForm = signal(true);
  protected readonly showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed((): ChangeConfirmationI18n => ({ cancel: this.i18n().cancel(), save: this.i18n().save() }));

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData(), 'confirm');
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set({ ...this.settings() });
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }

  protected async invite(): Promise<void> {
    await dismissOverlay(this.modalController, null, 'invite');
  }
}
