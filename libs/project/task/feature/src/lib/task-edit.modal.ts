import { Component, computed, inject, Injector, input, linkedSignal, resource, runInInjectionContext, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { catchError, firstValueFrom, of, switchMap } from 'rxjs';
import { IonAccordionGroup, IonButton, IonButtons, IonContent, IonIcon, IonItem, IonLabel, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ApprovalModelName, CategoryListModel, ProjectModel, TaskModel, TaskModelName, UserModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { coerceBoolean, hasRole, newAvatarInfo, safeStructuredClone, warn } from '@okr/shared-util-core';

import { CommentsAccordion } from '@okr/comment-feature';
import { ApplicationTaskCard, TaskForm } from '@okr/project-task-ui';
import { isTaskCompleted, parseApplicationTask } from '@okr/project-task-util';
import { AvatarSelect } from '@okr/avatar-ui';
import { AlertService, dismissOverlay, navigateByUrl, resourceParams } from '@okr/shared-util-angular';
import { ApprovalService } from '@okr/system-workflow-data-access';
import { ApprovalDecisionCard } from '@okr/system-workflow-ui';
import { WORKFLOW_I18N_KEYS, WorkflowI18n, canDecideApproval, canWithdrawApproval } from '@okr/system-workflow-util';

import { MembershipService } from '@okr/relationship-membership-data-access';
import { ExitSettlementCard } from '@okr/relationship-membership-ui';
import {
  chfRappen, choiceConfirmText, EXIT_SETTLEMENT_I18N_KEYS, EXIT_SETTLEMENT_TAG, ExitSettlementI18n, fillExitText, SettlementChoice, settleErrorText,
} from '@okr/relationship-membership-util';

import { TaskStore } from './task.store';
import { AppStore } from '@okr/shared-feature';
import { AbsenceService } from '@okr/relationship-absence-data-access';
import { AbsenceHint } from '@okr/relationship-absence-ui';

/** `linkKey` prefix of the course tasks (`isCourseLinkKey` in @okr/calendar-course-util; not imported, to keep that lib lazy) */
const COURSE_LINK_PREFIX = 'course.';
const COURSE_HELP_OPEN_KEY = '@calendar/course/feature.help.open';

@Component({
  selector: 'okr-task-edit-modal',
  standalone: true,
  imports: [
    Header, ChangeConfirmation, TaskForm, ApplicationTaskCard, CommentsAccordion,
    AvatarSelect, AbsenceHint, ApprovalDecisionCard, ExitSettlementCard, SvgIconPipe,
    IonContent, IonAccordionGroup, IonButton, IonButtons, IonIcon, IonItem, IonLabel
  ],
  providers: [TaskStore],
  template: `
    <!-- the advanced-settings toggle lives in the toolbar, left of the close button -->
    <okr-header [i18n]="{ title: headerTitle() }" [isModal]="true"
      actionIcon="toggle" [actionTitle]="store.i18n.form_advanced_label()"
      (actionClicked)="showAdvanced.set(!showAdvanced())">
      @if (isCourseTask()) {
        <!-- left of the advanced-settings toggle: the course help (spec 1.132 §10) -->
        <ion-buttons okrHeaderEnd slot="end">
          <ion-button (click)="showCourseHelp()" [title]="courseHelpLabel()" [attr.aria-label]="courseHelpLabel()">
            <ion-icon slot="icon-only" src="{{ 'info-circle' | svgIcon }}" />
          </ion-button>
        </ion-buttons>
      }
    </okr-header>
    @if(showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if(approval(); as approval) {
        <okr-approval-decision-card [approval]="approval" [i18n]="workflowI18n"
          [canDecide]="canDecide()" [canWithdraw]="canWithdraw()" (decided)="onDecided($event)" />
      }
      @if(showSettlement()) {
        @if(settlementPreview(); as preview) {
          <okr-exit-settlement-card [settlement]="preview.settlement" [i18n]="exitI18n" [done]="preview.done"
            [decision]="preview.decision ?? ''" [busy]="settleBusy()" (chosen)="onChosen($event)" />
        }
      }
      @if(formData(); as formData) {
        <okr-task-form
          [i18n]="store.i18n"
          [formData]="formData"
          (formDataChange)="onFormDataChange($event)"
          [currentUser]="currentUser()"
          [showForm]="showForm()"
          [allTags]="allTags()"
          [tenantId]="tenantId()"
          [states]="states()"
          [priorities]="priorities()"
          [importances]="importances()"
          [projects]="projects()"
          [readOnly]="isReadOnly()"
          [showPayload]="!applicationInfo()"
          [(showAdvanced)]="showAdvanced"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
          (relatedClicked)="openRelated($event)"
        />
        <!-- collapsed, the assignee is hidden but the due date is still editable -->
        @if (!showAdvanced()) {
          <okr-absence-hint [absence]="assigneeAbsence()" text="period" />
        }
      }
      @if(applicationInfo(); as info) {
        <okr-application-task-card [info]="info" [i18n]="store.i18n" [senderName]="senderName()"
          [canEdit]="canEditApplication()" (editClicked)="editApplication($event)" />
      }

      @if(showAdvanced()) {
        <okr-avatar-select
          name="assignee"
          [title]="store.i18n.assignee()"
          [note]="store.i18n.assignee_description()"
          [avatar]="assignee()"
          [readOnly]="isReadOnly()"
          (selectClicked)="selectPerson('assignee')"
        />
        <okr-absence-hint [absence]="assigneeAbsence()" text="period" />

        <okr-avatar-select
          name="author"
          [title]="store.i18n.author()"
          [note]="store.i18n.author_description()"
          [avatar]="author()"
          [readOnly]="isReadOnly() || !canPickAuthor()"
          (selectClicked)="selectPerson('author')"
          />

        @if (!isMeetingTask()) {
          <ion-item lines="none">
            <ion-label>
              <h3>{{ store.i18n.shareGroupLabel() }}</h3>
              <p>{{ shareGroupName() || store.i18n.shareGroupNone() }}</p>
            </ion-label>
            @if (!isReadOnly()) {
              <ion-button slot="end" fill="clear" (click)="selectShareGroup()">{{ store.i18n.shareGroupSelect() }}</ion-button>
              @if (formData()?.shareKey) {
                <ion-button slot="end" fill="clear" (click)="onFieldChange('shareKey', '')">{{ store.i18n.shareGroupClear() }}</ion-button>
              }
            }
          </ion-item>
        }
      }

      <!-- «Aufgabe delegieren» is a secondary action, not a save: it writes the hand-over itself and
           closes this modal. Hidden while the form has unsaved edits, which it would drop. -->
      @if(canDelegate() && !formDirty()) {
        <ion-button expand="block" fill="outline" class="ion-margin" (click)="delegate()">
          <ion-icon slot="start" src="{{ 'person' | svgIcon }}" />
          {{ store.i18n.delegate() }}
        </ion-button>
      }

      <!-- Commenting is NOT part of editing the task: a viewer may always answer a
           Schadenmeldung, so the accordion is open and its add button enabled even in
           view mode ([readOnly]=false, independent of the form's own readOnly). -->
      <!-- a new task has no okey yet: comments would attach to the dangling key 'task.' -->
      @if(!isNew()) {
        <ion-accordion-group value="comments">
          <okr-comments-accordion [parentKey]="parentKey()" [readOnly]="false" />
        </ion-accordion-group>
      }
    </ion-content>
  `
})
export class TaskEditModal {
  private readonly modalController = inject(ModalController);
  private readonly router = inject(Router);
  protected readonly store = inject(TaskStore);
  private readonly approvalService = inject(ApprovalService);
  private readonly alertService = inject(AlertService);
  private readonly membershipService = inject(MembershipService);
  private readonly i18nService = inject(I18nService);
  private readonly injector = inject(Injector);
  private readonly absenceService = inject(AbsenceService);
  protected readonly exitI18n = inject(I18nService).translateAll(EXIT_SETTLEMENT_I18N_KEYS) as ExitSettlementI18n;
  protected readonly workflowI18n = inject(I18nService).translateAll(WORKFLOW_I18N_KEYS) as WorkflowI18n;

  // inputs
  public task = input.required<TaskModel>();
  public currentUser = input<UserModel | undefined>();
  public readonly tags = input<string>('');
  /** When set, the tag vocabulary is read live, so a value added via «Werte bearbeiten» validates at once. */
  public readonly tagModel = input<string>('');
  private readonly appStore = inject(AppStore);
  protected readonly allTags = computed(() => this.tagModel() ? this.appStore.getTags(this.tagModel()) : this.tags());
  public readonly tenantId = input.required<string>();
  public readonly states = input.required<CategoryListModel>();
  public readonly priorities = input.required<CategoryListModel>();
  public readonly importances = input.required<CategoryListModel>();
  public readonly projects = input<ProjectModel[]>([]);
  public readOnly = input(true);
  protected isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  
  // signals
  protected formDirty = signal(false);
  protected formValid = signal(false);
  public formData = linkedSignal(() => safeStructuredClone(this.task()));
  protected showForm = signal(true);
  protected isNew = computed(() => (this.task().okey ?? '').length === 0);
  // shared with the form; drives name, author + share group here. A new task opens expanded: the
  // simplified view shows the name only as a title, so an empty new task could not be named.
  protected showAdvanced = linkedSignal(() => this.isNew());

  // derived
  protected headerTitle = computed(() => this.store.getTitleLabel(this.isReadOnly(), this.task().okey, ));
  protected readonly parentKey = computed(() => `${TaskModelName}.${this.task().okey}`);
  protected readonly isMeetingTask = computed(() => (this.formData()?.relatedKey ?? '').startsWith('meeting.'));
  protected readonly shareGroupName = computed(() => {
    const key = this.formData()?.shareKey ?? '';
    return key ? (this.store.appStore.getGroup(key)?.name ?? key) : '';
  });
  // no fallback to the current user: an empty author/assignee must look empty, since that is what is saved
  protected author = computed(() => this.formData()?.author);
  protected assignee = computed(() => this.formData()?.assignee);
  // a warning only: saving stays possible
  protected readonly assigneeAbsence = computed(() => {
    const task = this.formData();
    if (!task || this.isReadOnly() || isTaskCompleted(task)) return undefined;
    return this.absenceService.forTask(task.assignee, task.dueDate ?? '');
  });
  // The create rule denies setting an author other than yourself unless privileged (spec 1.72
  // §4); the author picker must not offer what the rules would reject. `hasRole('privileged', …)`
  // also covers admin (see auth.util.ts).
  protected readonly canDelegate = computed(() => !this.isReadOnly() && this.store.canDelegateTask(this.task()));
  protected canPickAuthor = computed(() => hasRole('privileged', this.currentUser()));
  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.store.i18n.cancel(), save: this.store.i18n.save()} as ChangeConfirmationI18n));

  /** spec 1.88 §5.7 — the approval this task was opened for, if any */
  protected readonly approvalKey = computed(() => {
    const rk = this.task().relatedKey ?? '';
    return rk.startsWith(`${ApprovalModelName}.`) ? rk.slice(ApprovalModelName.length + 1) : '';
  });
  protected readonly approval = toSignal(
    toObservable(this.approvalKey).pipe(switchMap((key) => (key ? this.approvalService.read(key).pipe(catchError(() => of(undefined))) : of(undefined)))),
  );
  /** spec 1.105 — the treasurer task of an exit settlement; the card is for treasurers only (admin passes) */
  protected readonly isExitSettlement = computed(() =>
    (this.task().relatedKey ?? '').startsWith('membership.') && (this.task().tags ?? '').split(',').map((t) => t.trim()).includes(EXIT_SETTLEMENT_TAG));
  protected readonly showSettlement = computed(() => this.isExitSettlement() && !this.isNew() && hasRole('treasurer', this.currentUser()));
  protected readonly settleBusy = signal(false);
  protected readonly settlementPreview = resource({
    params: resourceParams(() => (this.showSettlement() ? this.task().okey : '')),
    loader: async ({ params }) => {
      if (!params) return undefined;
      try {
        return await this.membershipService.settleExit(params, 'preview');
      } catch (error) {
        // never swallow: without the figures the treasurer would decide blind
        warn('TaskEditModal.settlementPreview: ' + error);
        this.alertService.error(this.settleError(error));
        return undefined;
      }
    },
  }).value;
  /** an Anmeldung task: the applicant from the submission note, shown as a card instead of the raw JSON */
  protected readonly applicationInfo = computed(() => parseApplicationTask(this.task()));
  // `applications` is readable by privileged/admin only (firestore.rules)
  protected readonly canEditApplication = computed(() => hasRole('privileged', this.currentUser()));
  protected readonly senderName = computed(() => `${this.currentUser()?.firstName ?? ''} ${this.currentUser()?.lastName ?? ''}`.trim());

  /** spec 1.132 §10 — the end task and the treasurer's review task of a course link to it with `course.<key>` */
  protected readonly isCourseTask = computed(() => (this.task().linkKey ?? '').startsWith(COURSE_LINK_PREFIX));
  // the course bundle is only fetched for a course task: the label is the only reason this modal would load it
  protected readonly courseHelpLabel = toSignal(
    toObservable(this.isCourseTask).pipe(switchMap((isCourse) => (isCourse ? this.i18nService.translate(COURSE_HELP_OPEN_KEY) : of('')))),
    { initialValue: '' },
  );
  private readonly myPersonKey = computed(() => this.currentUser()?.personKey ?? '');
  private readonly isAdmin = computed(() => hasRole('admin', this.currentUser()));
  protected readonly canDecide = computed(() => {
    const a = this.approval();
    return !!a && canDecideApproval(a, this.myPersonKey(), this.isAdmin());
  });
  protected readonly canWithdraw = computed(() => {
    const a = this.approval();
    return !!a && canWithdrawApproval(a, this.myPersonKey(), this.isAdmin());
  });

 /******************************* actions *************************************** */
  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData(), 'confirm');  
  }

  /**
   * The (i) of a course task. The course libs stay out of the task bundle: they load on the first click (the
   * same lazy edge the course list uses for its edit modal).
   */
  protected async showCourseHelp(): Promise<void> {
    const [{ openCourseHelp }, { courseTaskHelpRole }] = await Promise.all([import('@okr/calendar-course-ui'), import('@okr/calendar-course-util')]);
    await openCourseHelp(this.modalController, courseTaskHelpRole(this.task()));
  }

  /**
   * «Anmeldung ändern»: the application edit modal over this one. The application libs load on the
   * first click only (same lazy edge as the course help).
   */
  protected async editApplication(applicationKey: string): Promise<void> {
    if (!applicationKey) return;
    try {
      const [{ ApplicationService }, { ApplicationEditModal }, { APPLICATION_I18N_KEYS }] = await Promise.all([
        import('@okr/application-data-access'), import('@okr/application-feature'), import('@okr/application-util'),
      ]);
      const service = this.injector.get(ApplicationService);
      const application = await firstValueFrom(service.read(applicationKey));
      if (!application || application.isArchived) {
        await this.alertService.showToast(this.store.i18n.application_edit_not_found());
        return;
      }
      // translateAll builds signals (toSignal): it needs an injection context outside the constructor
      const i18n = runInInjectionContext(this.injector, () => this.i18nService.translateAll(APPLICATION_I18N_KEYS));
      const modal = await this.modalController.create({
        component: ApplicationEditModal,
        componentProps: { application, currentUser: this.currentUser(), i18n, responsible: await service.readResponsible(application) },
      });
      await modal.present();
      const { data, role } = await modal.onWillDismiss();
      if (role === 'confirm' && data) await service.saveEdited(application, data, this.currentUser());
    } catch (error) {
      // never swallow: a failed open would look like a dead button
      warn('TaskEditModal.editApplication: ' + error);
      this.alertService.error(this.store.i18n.application_edit_error());
    }
  }

  /** Leave the modal for the record this task was opened for (its `relatedKey` back-link). */
  protected async openRelated(url: string): Promise<void> {
    if (!url) return;
    await dismissOverlay(this.modalController);
    await navigateByUrl(this.router, url);
  }

  /** decideApproval sets the task done server-side; this modal never saves the task for a decision. */
  protected async onDecided(d: { decision: 'approve' | 'reject' | 'withdraw'; note: string }): Promise<void> {
    const key = this.approvalKey();
    if (!key) return;
    try {
      await this.approvalService.decide(key, d.decision, d.note);
      await dismissOverlay(this.modalController);
    } catch (error) {
      // never swallow: a failed decision would look like a successful one
      warn('TaskEditModal.onDecided: ' + error);
      this.alertService.error(`${this.workflowI18n.approval_decided_error()} ${error instanceof Error ? error.message : ''}`);
    }
  }

  /** Confirm, run the chosen settlement on the server (it closes the task) and leave the modal. */
  protected async onChosen(choice: SettlementChoice): Promise<void> {
    const key = this.task().okey;
    const settlement = this.settlementPreview()?.settlement;
    if (!key || !settlement || this.settleBusy()) return;
    const text = fillExitText(choiceConfirmText(this.exitI18n, choice), { amount: chfRappen(settlement.refundRappen), year: settlement.exitYear });
    if (!(await this.alertService.confirm(text, true))) return;
    this.settleBusy.set(true);
    try {
      const result = await this.membershipService.settleExit(key, choice);
      await this.alertService.showToast(result.decision || this.exitI18n.done_toast());
      await dismissOverlay(this.modalController);
    } catch (error) {
      // never swallow: a failed settlement would look like a successful one
      warn('TaskEditModal.onChosen: ' + error);
      this.alertService.error(this.settleError(error));
    } finally {
      this.settleBusy.set(false);
    }
  }

  private settleError(error: unknown): string {
    const reason = (error as { details?: { reason?: string } })?.details?.reason;
    // never an empty toast: the scoped bundle may not be loaded yet
    return settleErrorText(this.exitI18n, reason) || 'Das hat nicht geklappt. Bitte versuche es später noch einmal.';
  }

  /** Hand the task over (TaskStore.delegate); on success this modal's copy is stale, so close without saving. */
  protected async delegate(): Promise<void> {
    if (await this.store.delegate(this.task())) {
      await dismissOverlay(this.modalController, undefined, 'delegated');
    }
  }

  public async cancel(): Promise<void> {
    this.formDirty.set(false);
    this.formData.set(safeStructuredClone(this.task()));  // reset the form
    // re-mount the form so its field state (touched, error notes) starts fresh
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }

  protected onFieldChange(fieldName: string, fieldValue: string | string[] | number | boolean): void {
    this.formDirty.set(true);
    this.formData.update((vm: TaskModel | undefined) => {
      if (!vm) return vm;
      return { ...vm, [fieldName]: fieldValue };
    });      
  }

  protected onFormDataChange(formData: TaskModel): void {
    this.formData.set(formData);
  }

  protected async selectShareGroup(): Promise<void> {
    const group = await this.store.selectGroup();
    if (group) this.onFieldChange('shareKey', group.okey);
  }

  protected async selectPerson(type: 'author' | 'assignee'): Promise<void> {
    const person = await this.store.selectPerson();
    if (!person) return;
    const avatar = newAvatarInfo(person.okey, person.firstName, person.lastName, 'person', person.gender, '', '');
    this.formData.update((vm) => {
      if (!vm) return vm;
      return ({...vm, [type]: avatar });
    });      
    this.formDirty.set(true);
  }
}
