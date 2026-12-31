
import { CUSTOM_ELEMENTS_SCHEMA, Component, OnInit, PLATFORM_ID, computed, effect, inject, input } from '@angular/core';
import { ActionSheetController, ActionSheetOptions, IonCard, IonCardContent, IonLabel } from '@ionic/angular';

import { EmptyList, MoreButton, OptionalCardHeader, Spinner, ImgDirective } from '@okr/shared-ui';
import { debugMessage, hasRole } from '@okr/shared-util-core';
import { createActionSheetButton, createActionSheetOptions, isBrowser } from '@okr/shared-util-angular';
import { PrettyDatePipe, SvgIconPipe } from '@okr/shared-pipes';
import { TaskModel, TasksConfig, TasksSection } from '@okr/shared-models';

import { AvatarPipe } from '@okr/avatar-ui';
import { AbsenceIcon } from '@okr/relationship-absence-ui';
import { getAbsencePersonKey, isTaskCompleted } from '@okr/project-task-util';

import { TasksStore } from './tasks-section.store';
import { reservedListHeight } from './list-reservation';


@Component({
  selector: 'okr-tasks-section',
  standalone: true,
  styles: [
    `
      ion-card-content {
        padding: 0px;
      }
      ion-card {
        padding: 0px;
        margin: 0px;
        border: 0px;
        box-shadow: none !important;
      }
      ion-label { font-size: 1em; }
      ion-icon { font-size: 28px; width: 28px; height: 28px; margin-inline-end: 8px;}
    `,
  ],
  providers: [TasksStore], 
  imports: [
    ImgDirective, SvgIconPipe, PrettyDatePipe, AvatarPipe,
    OptionalCardHeader, Spinner, EmptyList, MoreButton,
    IonCard, IonCardContent, IonLabel,
    AbsenceIcon
  ],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
        <ion-card>
            <okr-optional-card-header [intro]="section()?.intro" [introPosition]="section()?.introPosition" [title]="title()" [subTitle]="subTitle()" [count]="numberOfTasks()" />
            <ion-card-content>
                <div class="list-area" [style.min-height.px]="reservedHeight()">
                @if(isLoading()) {
                    <okr-spinner />
                } @else if(numberOfTasks() === 0) {
                    <okr-empty-list [message]="store.i18n.task_empty()" />
                } @else {
                    <ion-list lines="inset">
                        @for(task of tasks(); track $index) {
                            <ion-item (click)="showActions(task)">
                                <ion-icon src="{{ getIcon(task) | svgIcon }}" />
                                <div class="tags ion-hide-md-down">
                                @for (tag of task.tags.split(','); track tag) {
                                    @if(tag.length > 0) {
                                    <ion-chip color="primary">
                                        <ion-label>{{ tag }}</ion-label>
                                    </ion-chip>
                                    }
                                }
                                </div>
                                <ion-label class="name">{{ task.name }}</ion-label>
                                @if(task.dueDate.length > 0) {
                                <ion-label>{{ task.dueDate | prettyDate }}</ion-label>
                                }
                                @if(task.assignee !== undefined) {
                                <ion-avatar>
                                    <img okrImg src="{{ task.assignee.modelType + '.' + task.assignee.key | avatar }}" alt="Avatar of the assigned person" />
                                </ion-avatar>
                                <okr-absence-icon [personKey]="getAbsencePersonKey(task)" />
                                }
                            </ion-item>
                        }
                    </ion-list>
                }
                </div>
                @if(showMoreButton() && !editMode()) {
                  <okr-more-button [url]="moreUrl()" [label]="store.i18n.task_more_button()"/>
                }
            </ion-card-content>
        </ion-card>
  `,
})
export class TasksSectionComponent implements OnInit {
  protected store = inject(TasksStore);
  protected readonly getAbsencePersonKey = getAbsencePersonKey;
  private readonly platformId = inject(PLATFORM_ID);
  private actionSheetController = inject(ActionSheetController);
  
  // inputs
  public section = input<TasksSection>();
  public editMode = input<boolean>(false);

  // derived values
  protected readonly title = computed(() => this.section()?.title);
  protected readonly subTitle = computed(() => this.section()?.subTitle);
  protected readonly config = computed(() => this.section()?.properties as TasksConfig | undefined);
  protected readonly moreUrl = computed(() => this.config()?.moreUrl ?? '');
  protected readonly showMoreButton = computed(() => this.moreUrl().length > 0);
  protected readonly maxItems = computed(() => this.config()?.maxItems ?? undefined); // undefined = show all tasks
  protected readonly tasks = computed(() => this.store.tasks());
  protected readonly numberOfTasks = computed(() => this.store.totalTaskCount());
  protected currentUser = computed(() => this.store.currentUser());
  // The store's loading state, not a constant: while the query runs the section must show a
  // spinner, not claim 'no open tasks' and then jump when the rows arrive (CLS 0.136).
  protected readonly isLoading = computed(() => this.store.isLoading());
  protected readonly reservedHeight = reservedListHeight(computed(() => this.section()?.okey), this.maxItems, this.isLoading, computed(() => this.tasks().length));

  private imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

   constructor() {
    effect(() => {
      this.store.setConfig(this.maxItems());
      debugMessage(`TasksSection(): maxItems=${this.maxItems()}`, this.currentUser());
    });
  }

  ngOnInit(): void {
    if (isBrowser(this.platformId)) {
      // angular component calls render() from ngAfterViewInit() which is too early for fullcalendar in Ionic (should be in ionViewDidLoad())
      // the calendar renders correctly if render() is called after the page is loaded, e.g. by resizing the window.
      // that's what this hack is doing: trigger resize window after 1ms
      setTimeout( () => {
        if (isBrowser(this.platformId)) {
          window.dispatchEvent(new Event('resize'));
        }
      }, 1);
    }
  }

  /**
   * Displays an ActionSheet with all possible actions on a Task. Only actions are shown, that the user has permission for.
   * After user selected an action this action is executed.
   * @param task 
   */
  protected async showActions(task: TaskModel): Promise<void> {
    if (this.editMode()) return;
    const actionSheetOptions = createActionSheetOptions(this.store.i18n.as_title());
    this.addActionSheetButtons(actionSheetOptions, task);
    await this.executeActions(actionSheetOptions, task);
  }

  /**
   * Fills the ActionSheet with all possible actions, considering the user permissions.
   * @param task 
   */
  private addActionSheetButtons(actionSheetOptions: ActionSheetOptions, task: TaskModel): void {
    // same rules as the task list (@okr/project-task-util): author/assignee may complete and edit, the author may delete
    const canChange = this.store.canChangeTask(task);
    if (canChange && !isTaskCompleted(task)) {
      actionSheetOptions.buttons.push(createActionSheetButton('task.complete', this.store.i18n.task_complete(), this.imgixBaseUrl, 'checkbox-circle'));
    }
    if (canChange) {
      actionSheetOptions.buttons.push(createActionSheetButton('task.edit', this.store.i18n.task_edit(), this.imgixBaseUrl, 'edit'));
    } else if (hasRole('registered', this.currentUser())) {
      actionSheetOptions.buttons.push(createActionSheetButton('task.view', this.store.i18n.task_view(), this.imgixBaseUrl, 'eye-on'));
    }
    if (this.store.canDeleteTask(task)) {
        actionSheetOptions.buttons.push(createActionSheetButton('task.delete', this.store.i18n.task_delete(), this.imgixBaseUrl, 'trash'));
    }
    actionSheetOptions.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
    if (actionSheetOptions.buttons.length === 1) { // only cancel button
      actionSheetOptions.buttons = [];
    }
  }

  /**
   * Displays the ActionSheet, waits for the user to select an action and executes the selected action.
   * @param actionSheetOptions 
   * @param task 
   */
  private async executeActions(actionSheetOptions: ActionSheetOptions, task: TaskModel): Promise<void> {
    if (actionSheetOptions.buttons.length > 0) {
      const actionSheet = await this.actionSheetController.create(actionSheetOptions);
      await actionSheet.present();
      const { data } = await actionSheet.onDidDismiss();
      if (!data) return;
      switch (data.action) {
        case 'task.complete':
            await this.store.toggleCompleted(task);
            break;
        case 'task.view':
            await this.store.edit(task, true);
            break;
        case 'task.edit':
            await this.store.edit(task, !this.store.canChangeTask(task));
            break;
        case 'task.delete':
            await this.store.delete(task);
            break;
      }
    }
  }

  protected getIcon(task: TaskModel): string {
    return isTaskCompleted(task) ? 'checkbox-circle' : 'circle';
  }
}
