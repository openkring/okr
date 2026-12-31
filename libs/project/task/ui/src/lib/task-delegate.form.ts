import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent } from '@ionic/angular';

import { DESCRIPTION_LENGTH } from '@okr/shared-constants';
import { AbsenceModel, AvatarInfo } from '@okr/shared-models';
import { ErrorNote, TextareaInput, TextareaInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { AvatarSelect } from '@okr/avatar-ui';
import { AbsenceHint } from '@okr/relationship-absence-ui';

import { TaskDelegateFormModel, taskDelegateValidations, TaskI18n } from '@okr/project-task-util';

/**
 * «Aufgabe delegieren»: the new responsible person and a short note for them. The person is picked
 * by the parent modal (`selectClicked`); this form only shows and validates it.
 */
@Component({
  selector: 'okr-task-delegate-form',
  standalone: true,
  imports: [AvatarSelect, AbsenceHint, ErrorNote, TextareaInput, IonCard, IonCardContent],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <okr-avatar-select
          name="assignee"
          [title]="i18n().delegate_assignee()"
          [note]="i18n().delegate_assignee_description()"
          [selectLabel]="i18n().delegate_select()"
          [avatar]="assignee()"
          [readOnly]="false"
          (selectClicked)="selectClicked.emit()"
        />
        <okr-error-note [errors]="assigneeErrors()" />
        <okr-absence-hint [absence]="absence()" text="period" />

        <ion-card>
          <ion-card-content class="ion-no-padding">
            <okr-textarea-input [i18n]="noteI18n()" [value]="note()"
              (valueChange)="onNoteChange($event)" [errors]="noteErrors()"
              [maxLength]="descriptionLength" [rows]="3" [readOnly]="false" />
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class TaskDelegateForm {
  // inputs
  public readonly i18n = input.required<TaskI18n>();
  public formData = model.required<TaskDelegateFormModel>();
  /** the task's current assignee: delegating to them would change nothing */
  public readonly currentAssigneeKey = input('');
  /** the absence of the chosen person around the due date, if any; a warning only */
  public readonly absence = input<AbsenceModel | undefined>();
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();
  public readonly selectClicked = output<void>();

  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly descriptionLength = DESCRIPTION_LENGTH;

  // the suite needs the current assignee, which validateVestTree does not pass: add it via a closure
  private readonly suiteWithContext = (vm: TaskDelegateFormModel) => taskDelegateValidations(vm, this.currentAssigneeKey());
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly delegateForm = form(this.formData, (path) => validateVestTree(path, this.suiteWithContext as any));
  private readonly validationResult = vestErrors(this.delegateForm);
  protected readonly assigneeErrors = computed(() => this.validationResult().getErrors('assignee'));
  protected readonly noteErrors = computed(() => this.validationResult().getErrors('note'));

  constructor() {
    effect(() => this.valid.emit(this.delegateForm().valid()));
  }

  protected readonly assignee = computed<AvatarInfo | undefined>(() => this.formData()?.assignee);
  protected readonly note = computed(() => this.formData()?.note ?? '');
  protected readonly noteI18n = computed(() => ({
    name: 'note',
    label: this.i18n().delegate_note_label(),
    placeholder: this.i18n().delegate_note_placeholder(),
  } as TextareaInputI18n));

  protected onNoteChange(note: string): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, note }));
  }
}
