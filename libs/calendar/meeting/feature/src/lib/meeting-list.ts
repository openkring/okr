import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { ActionSheetController, ActionSheetOptions, IonButton, IonButtons, IonCol, IonContent, IonGrid, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonMenuButton, IonNote, IonPopover, IonRow, IonTitle, IonToolbar } from '@ionic/angular';

import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { MeetingModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { AlertService, createActionSheetButton, createActionSheetDivider, createActionSheetOptions } from '@okr/shared-util-angular';
import { convertDateFormatToString, DateFormat, hasRole, contextMenuId } from '@okr/shared-util-core';

import { MeetingStore } from './meeting.store';

type MeetingSortField = 'date' | 'name' | 'status';

@Component({
  selector: 'okr-meeting-list',
  standalone: true,
  imports: [
    SvgIconPipe, Spinner, EmptyList, ListFilter, Menu,
    IonHeader, IonToolbar, IonButtons, IonButton, IonTitle, IonMenuButton, IonIcon,
    IonContent, IonList, IonItem, IonLabel, IonNote, IonPopover, IonGrid, IonRow, IonCol,
  ],
  providers: [MeetingStore],
  styles: [`.clickable { cursor: pointer; user-select: none; }`],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ filteredCount() }}/{{ count() }} {{ store.i18n.plural() }}</ion-title>
        @if (!readOnly()) {
          <ion-buttons slot="end">
            @if (menuItemsStore.canOpen(contextMenuName())) {
              <ion-button id="{{ popupId }}">
                <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
              </ion-button>
              <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true"
                [dismissOnSelect]="true" (ionPopoverDidDismiss)="onPopoverDismiss($event)">
                <ng-template>
                  <ion-content><okr-menu [menuName]="contextMenuName()" /></ion-content>
                </ng-template>
              </ion-popover>
            }
          </ion-buttons>
        }
      </ion-toolbar>

      <okr-list-filter
        (searchTermChanged)="store.setSearchTerm($event)"
        (tagChanged)="store.setSelectedTag($event)"
        [tags]="tags()"
      />

      <ion-toolbar color="primary" class="ion-hide-sm-down">
        <ion-grid>
          <ion-row>
            <ion-col size="3" class="clickable" (click)="setSort('date')"><ion-label><strong>{{ store.i18n.meetingDate_label() }}{{ sortIcon('date') }}</strong></ion-label></ion-col>
            <ion-col size="6" class="clickable" (click)="setSort('name')"><ion-label><strong>{{ store.i18n.name_label() }}{{ sortIcon('name') }}</strong></ion-label></ion-col>
            <ion-col size="3" class="ion-hide-md-down clickable" (click)="setSort('status')"><ion-label><strong>{{ store.i18n.state_label() }}{{ sortIcon('status') }}</strong></ion-label></ion-col>
          </ion-row>
        </ion-grid>
      </ion-toolbar>
    </ion-header>

    <ion-content>
      @if (isLoading()) {
        <okr-spinner />
      } @else if (filteredCount() === 0) {
        <okr-empty-list [message]="store.i18n.empty()" />
      } @else {
        <ion-list lines="inset">
          @for (meeting of filtered(); track meeting.okey) {
            <ion-item button [detail]="false" (click)="showActions(meeting)">
              <ion-label>
                <h2>{{ meeting.name }}</h2>
                <p class="ion-hide-sm-down">{{ viewDate(meeting) }} {{ meeting.startTime }}</p>
              </ion-label>
              <ion-note slot="end" class="ion-hide-md-down">{{ meeting.state }}</ion-note>
            </ion-item>
          }
        </ion-list>
      }
    </ion-content>
  `
})
export class MeetingList {
  protected readonly menuItemsStore = inject(MenuItemsStore);
  protected readonly store = inject(MeetingStore);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly alertService = inject(AlertService);
  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  // inputs — the route supplies both
  public readonly listId = input('all');
  public readonly contextMenuName = input.required<string>();

  // derived
  protected readonly count = computed(() => this.store.meetingsCount());
  // sort state (local: the store keeps its newest-first default)
  private sortField = signal<MeetingSortField>('date');
  private sortAsc   = signal(false);

  protected readonly filtered = computed(() => {
    const list = this.store.filteredMeetings() ?? [];
    const field = this.sortField();
    const dir   = this.sortAsc() ? 1 : -1;
    return [...list].sort((a, b) => dir * (
      field === 'name'   ? (a.name ?? '').localeCompare(b.name ?? '') :
      field === 'status' ? (a.state ?? '').localeCompare(b.state ?? '') :
                           (a.meetingDate ?? '').localeCompare(b.meetingDate ?? '')
    ));
  });
  protected readonly filteredCount = computed(() => this.filtered().length);
  protected readonly isLoading = computed(() => this.store.isLoading());
  protected readonly currentUser = computed(() => this.store.currentUser());
  protected readonly readOnly = computed(() => !hasRole('privileged', this.currentUser()));
  protected readonly tags = computed(() => this.store.getTags());
  protected readonly popupId = contextMenuId('c_meetings');

  constructor() {
    effect(() => this.store.setListId(this.listId()));
  }

  protected viewDate(meeting: MeetingModel): string {
    return convertDateFormatToString(meeting.meetingDate, DateFormat.StoreDate, DateFormat.ViewDate, false);
  }

  protected sortIcon(field: MeetingSortField): string {
    if (this.sortField() !== field) return '';
    return this.sortAsc() ? ' ↑' : ' ↓';
  }

  protected setSort(field: MeetingSortField): void {
    this.sortAsc.set(this.sortField() === field ? !this.sortAsc() : true);
    this.sortField.set(field);
  }

  /*-------------------------- list-level actions --------------------------------*/
  public async onPopoverDismiss($event: CustomEvent): Promise<void> {
    switch ($event.detail.data) {
      case 'add': await this.store.add(this.readOnly()); break;
      case undefined: break;   // popover dismissed without a selection
      default: this.alertService.error(`MeetingList.onPopoverDismiss: unknown method ${$event.detail.data}`);
    }
  }

  /*-------------------------- per-item actions --------------------------------*/
  protected async showActions(meeting: MeetingModel): Promise<void> {
    const options = createActionSheetOptions(this.store.i18n.as_title());
    const onlineEvent = await this.store.onlineMeetingEventOf(meeting);
    this.addActionSheetButtons(options, meeting, !!onlineEvent);
    await this.executeActions(options, meeting);
  }

  private addActionSheetButtons(options: ActionSheetOptions, meeting: MeetingModel, hasOnlineMeeting: boolean): void {
    if (hasOnlineMeeting) {
      options.buttons.push(createActionSheetButton('meeting.onlineJoin', this.store.i18n.as_online_join(), this.imgixBaseUrl, 'video'));
      options.buttons.push(createActionSheetDivider());
    }
    if (this.readOnly()) {
      options.buttons.push(createActionSheetButton('meeting.view', this.store.i18n.view_label(), this.imgixBaseUrl, 'eye-on'));
    } else {
      options.buttons.push(createActionSheetButton('meeting.edit', this.store.i18n.as_edit(), this.imgixBaseUrl, 'edit'));
      options.buttons.push(createActionSheetButton('meeting.minutes', this.store.i18n.as_minutes(), this.imgixBaseUrl, 'document'));
      options.buttons.push(createActionSheetButton('meeting.pdf', this.store.i18n.as_pdf(), this.imgixBaseUrl, 'print'));
      if (meeting.minutesDocumentKey) {
        options.buttons.push(createActionSheetButton('meeting.send', this.store.i18n.as_send(), this.imgixBaseUrl, 'email'));
        if (meeting.state !== 'approved') {
          options.buttons.push(createActionSheetButton('meeting.approve', this.store.i18n.as_approve(), this.imgixBaseUrl, 'checkbox-circle'));
        }
      }
      if (hasRole('admin', this.currentUser())) {
        options.buttons.push(createActionSheetButton('meeting.delete', this.store.i18n.as_delete(), this.imgixBaseUrl, 'trash'));
      }
    }
    options.buttons.push(createActionSheetDivider());
    options.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
    if (options.buttons.length === 1) options.buttons = [];
  }

  private async executeActions(options: ActionSheetOptions, meeting: MeetingModel): Promise<void> {
    if (options.buttons.length === 0) return;
    const actionSheet = await this.actionSheetController.create(options);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    if (!data) return;
    switch (data.action) {
      case 'meeting.view':    await this.store.edit(meeting, true); break;
      case 'meeting.edit':    await this.store.edit(meeting, this.readOnly()); break;
      case 'meeting.minutes': await this.store.edit(meeting, this.readOnly(), true); break;
      case 'meeting.pdf':     await this.store.generateMinutesPdf(meeting); break;
      case 'meeting.send':    await this.store.sendMinutes(meeting); break;
      case 'meeting.approve': await this.store.requestApproval(meeting); break;
      case 'meeting.delete':  await this.store.delete(meeting, this.readOnly()); break;
      case 'meeting.onlineJoin': await this.store.joinOnlineMeeting(meeting.calEventKey); break;
    }
  }
}
