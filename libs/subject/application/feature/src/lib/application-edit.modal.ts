import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonAccordionGroup, IonContent, ModalController } from '@ionic/angular';

import { ApplicationModel, AvatarInfo, UserModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { safeStructuredClone } from '@okr/shared-util-core';
import { CommentsAccordion } from '@okr/comment-feature';
import { applicationCommentParentKey } from '@okr/application-data-access';
import { ApplicationI18n } from '@okr/application-util';
import { ApplicationForm } from '@okr/application-ui';

/**
 * Edits an application; dismisses with the edited ApplicationModel and role 'confirm' (the store saves it).
 * The state is edited in the form (a change of state has no side effects but closing the task); the
 * workflow actions with side effects (Aufnehmen, Beenden, Kurs zuteilen) live in the list's ActionSheet.
 * At the bottom, the application's log: the comments of the application, or of its person once one is recorded.
 * With `isNew`, the same form records an application that did not come in through a form (the store creates it).
 */
@Component({
  selector: 'okr-application-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, ApplicationForm, CommentsAccordion, IonContent, IonAccordionGroup],
  template: `
    <okr-header [i18n]="{ title: isNew() ? i18n().create_title() : i18n().update_title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-application-form
          [formData]="formData"
          (formDataChange)="onFormDataChange($event)"
          [i18n]="i18n()"
          [readOnly]="false"
          [courseName]="courseName()"
          [responsible]="responsible()"
          [personName]="personName()"
          [showForm]="showForm()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
      @if (!isNew()) {
        <ion-accordion-group value="comments">
          <okr-comments-accordion [parentKey]="commentParentKey()" [readOnly]="false" />
        </ion-accordion-group>
      }
    </ion-content>
  `
})
export class ApplicationEditModal {
  private readonly modalController = inject(ModalController);

  public readonly application = input.required<ApplicationModel>();
  public readonly currentUser = input<UserModel>();
  public readonly i18n        = input.required<ApplicationI18n>();
  /** name of the course of a course registration (the store resolves it from the course key) */
  public readonly courseName  = input('');
  /** «Verantwortlich»: the assignee of the application's task */
  public readonly responsible = input<AvatarInfo | undefined>(undefined);
  /** the name of the person recorded for this application */
  public readonly personName  = input('');
  /** a new application recorded by the back office (no form submission): other title, the store creates it */
  public readonly isNew       = input(false);

  protected formDirty = signal(false);
  protected formValid = signal(false);
  public formData = linkedSignal(() => safeStructuredClone(this.application()));
  protected showForm = signal(true);

  protected readonly commentParentKey = computed(() => applicationCommentParentKey(this.application()));
  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n().cancel(),
    save: this.isNew() ? this.i18n().create_save_label() : this.i18n().update_save_label(),
  } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData(), 'confirm');
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(safeStructuredClone(this.application()));
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);   // fresh form → clears stale Vest state
  }

  protected onFormDataChange(formData: ApplicationModel): void {
    this.formData.set(formData);
  }
}
