import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { PersonModel, TaskModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { getAvatarInfo } from '@okr/shared-util-core';
import { AbsenceService } from '@okr/relationship-absence-data-access';

import { newTaskDelegateFormModel, TASK_I18N_KEYS, TaskDelegateFormModel, TaskI18n } from '@okr/project-task-util';

import { TaskDelegateForm } from './task-delegate.form';

/**
 * «Aufgabe delegieren» — header, change-confirmation, one form (building-forms skill).
 *
 * Does NOT save itself: the caller (`TaskStore.delegate()`) gets `{ assignee, note }` back via
 * `dismiss(..., 'confirm')` and writes the delegation. The person picker lives in the feature lib,
 * so the caller hands it in as `selectPerson` — this modal never imports a store.
 */
@Component({
  selector: 'okr-task-delegate-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, TaskDelegateForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: i18n.delegate_title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()"
        (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-task-delegate-form
          [formData]="formData"
          (formDataChange)="onFormDataChange($event)"
          [i18n]="i18n"
          [currentAssigneeKey]="currentAssigneeKey()"
          [absence]="assigneeAbsence()"
          [showForm]="showForm()"
          (selectClicked)="selectAssignee()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `,
})
export class TaskDelegateModal {
  private readonly modalController = inject(ModalController);
  private readonly absenceService = inject(AbsenceService);
  protected readonly i18n = inject(I18nService).translateAll(TASK_I18N_KEYS) as TaskI18n;

  // inputs
  public readonly task = input.required<TaskModel>();
  public readonly defaultNote = input('');
  public readonly selectPerson = input.required<() => Promise<PersonModel | undefined>>();

  // signals
  protected readonly formDirty = signal(false);
  protected readonly formValid = signal(false);
  protected readonly showForm = signal(true);
  public formData = linkedSignal<TaskDelegateFormModel>(() => newTaskDelegateFormModel(this.defaultNote()));

  protected readonly currentAssigneeKey = computed(() => this.task().assignee?.key ?? '');
  protected readonly assigneeAbsence = computed(() => this.absenceService.forTask(this.formData().assignee, this.task().dueDate ?? ''));
  protected readonly showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n.cancel(),
    save: this.i18n.delegate_save(),
  } as ChangeConfirmationI18n));

  protected async selectAssignee(): Promise<void> {
    const person = await this.selectPerson()();
    if (!person) return;
    this.formData.update((vm) => ({ ...vm, assignee: getAvatarInfo(person, 'person') }));
    this.formDirty.set(true);
  }

  protected onFormDataChange(formData: TaskDelegateFormModel): void {
    this.formData.set(formData);
  }

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData(), 'confirm');
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(newTaskDelegateFormModel(this.defaultNote()));
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }
}
