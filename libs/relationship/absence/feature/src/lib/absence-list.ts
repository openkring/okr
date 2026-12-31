import { Component, computed, ErrorHandler, inject, input } from '@angular/core';
import {
  ActionSheetController, IonAvatar, IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonMenuButton,
  IonPopover, IonTitle, IonToolbar, ModalController,
} from '@ionic/angular';

import { AbsenceModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { DateInput, DateInputI18n, EmptyList, ErrorNote, ImgDirective, ListFilter, Spinner } from '@okr/shared-ui';
import { AlertService, createActionSheetButton, createActionSheetOptions } from '@okr/shared-util-angular';
import { contextMenuId, getAvatarName, prettyFormatDate } from '@okr/shared-util-core';

import { AvatarPipe } from '@okr/avatar-ui';
import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { showAbsenceDetails } from '@okr/relationship-absence-ui';
import { ABSENCE_I18N_KEYS } from '@okr/relationship-absence-util';

import { AbsenceAction, AbsenceListStore } from './absence-list.store';

/**
 * Who is away now or later, for every registered member: name, period and reason, by start. The context menu enters an
 * absence for somebody else and shows for privileged and memberAdmin only. There is no absence icon after the names: every
 * row is an absence.
 */
@Component({
  selector: 'okr-absence-list',
  standalone: true,
  imports: [
    AvatarPipe, DateInput, EmptyList, ErrorNote, ImgDirective, ListFilter, Menu, Spinner, SvgIconPipe,
    IonAvatar, IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonMenuButton, IonPopover, IonTitle,
    IonToolbar,
  ],
  providers: [AbsenceListStore],
  styles: [`ion-avatar { width: 30px; height: 30px; background-color: var(--ion-color-light); }`],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ rows().length }}/{{ store.absences().length }} {{ store.i18n.list_title() }}</ion-title>
        @if (store.mayEnterForOthers() && menuItemsStore.canOpen(contextMenuName())) {
          <ion-buttons slot="end">
            <ion-button id="{{ popupId }}">
              <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
            </ion-button>
            <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true"
              (ionPopoverDidDismiss)="onPopoverDismiss($event)">
              <ng-template>
                <ion-content><okr-menu [menuName]="contextMenuName()" /></ion-content>
              </ng-template>
            </ion-popover>
          </ion-buttons>
        }
      </ion-toolbar>

      <okr-list-filter
        (searchTermChanged)="store.setSearchTerm($event)"
        (stringsChanged)="store.setGroupKey($event)" [strings]="groupKeys()" [stringLabels]="groupNames()"
        stringsName="group" [stringsLabel]="store.i18n.list_group()" [selectedString]="store.groupKey()"
      />
      <ion-toolbar>
        <okr-date-input [i18n]="dateI18n()" [storeDate]="store.date()" (storeDateChange)="store.setDate($event)"
          [minDate]="store.absenceService.today()" [readOnly]="false" />
        <okr-error-note [errors]="dateErrors()" />
      </ion-toolbar>
    </ion-header>

    <ion-content>
      @if (store.isLoading()) {
        <okr-spinner />
      } @else if (store.loadFailed()) {
        <okr-empty-list [message]="store.i18n.load_failed()" />
      } @else if (rows().length === 0) {
        <okr-empty-list [message]="emptyText()" />
      } @else {
        <ion-list lines="inset">
          @for (row of rows(); track row.absence.okey) {
            <ion-item button [detail]="false" (click)="showActions(row.absence)">
              <ion-avatar slot="start">
                <img okrImg src="{{ 'person.' + row.absence.personKey | avatar:'person' }}" alt="" />
              </ion-avatar>
              <ion-label class="ion-text-wrap">
                <h3>{{ row.name }}</h3>
                <p>{{ row.period }}</p>
                @if (row.absence.reason) { <p>{{ row.absence.reason }}</p> }
              </ion-label>
            </ion-item>
          }
        </ion-list>
      }
    </ion-content>
  `,
})
export class AbsenceList {
  protected readonly store = inject(AbsenceListStore);
  protected readonly menuItemsStore = inject(MenuItemsStore);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly alertService = inject(AlertService);
  private readonly errorHandler = inject(ErrorHandler);
  private readonly modalController = inject(ModalController);

  // inputs
  /** the route carries it; there is only `all` so far */
  public readonly listId = input('all');
  public readonly contextMenuName = input.required<string>();

  protected readonly popupId = contextMenuId('c_absences');
  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  protected readonly rows = computed(() => this.store.filteredAbsences().map((absence) => ({
    absence,
    name: getAvatarName(absence.person),
    period: `${prettyFormatDate(absence.fromDate)} – ${prettyFormatDate(absence.toDate)}`,
  })));

  /** the first entry is «Alle»; without a group there is no filter */
  private readonly groups = computed(() => this.store.appStore.allGroups() ?? []);
  protected readonly groupKeys = computed(() => this.groups().length > 0 ? ['', ...this.groups().map((g) => g.okey)] : []);
  protected readonly groupNames = computed(() => [this.store.i18n.list_group_all(), ...this.groups().map((g) => g.name)]);

  protected readonly dateI18n = computed((): DateInputI18n => ({
    name: 'absenceDate', label: this.store.i18n.list_date(), placeholder: this.store.i18n.date_placeholder(),
  }));
  protected readonly dateErrors = computed(() => this.store.isDatePast() ? [ABSENCE_I18N_KEYS.list_date_past] : []);

  protected readonly emptyText = computed(() => {
    const i18n = this.store.i18n;
    switch (this.store.emptyReason()) {
      case 'no_match': return i18n.list_no_match();
      case 'none_on_date': return i18n.list_empty_date();
      default: return i18n.list_empty();
    }
  });

  /******************************* actions *************************************** */

  protected async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return;
    if (selectedMethod === 'add') await this.run(() => this.store.add());
    else this.alertService.error(`AbsenceList.onPopoverDismiss: unknown method ${selectedMethod}`);
  }

  protected async showActions(absence: AbsenceModel): Promise<void> {
    const i18n = this.store.i18n;
    const options = createActionSheetOptions(i18n.as_title());
    const buttons: Record<AbsenceAction, { label: string; icon: string }> = {
      'absence.details': { label: i18n.as_details(), icon: 'eye-on' },
      'absence.edit': { label: i18n.edit(), icon: 'edit' },
      'absence.delete': { label: i18n.delete(), icon: 'trash' },
      'cancel': { label: i18n.cancel(), icon: 'cancel' },
    };
    for (const action of this.store.actions(absence)) {
      options.buttons.push(createActionSheetButton(action, buttons[action].label, this.imgixBaseUrl, buttons[action].icon));
    }

    const actionSheet = await this.actionSheetController.create(options);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    switch (data?.action) {
      case 'absence.details': await this.run(() => showAbsenceDetails(this.modalController, absence)); break;
      case 'absence.edit': await this.run(() => this.store.edit(absence)); break;
      case 'absence.delete': await this.run(() => this.store.remove(absence)); break;
    }
  }

  /** Details, editor and person selection are loaded on demand, and that can fail. */
  private async run(action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error) {
      console.warn('AbsenceList:', error);
      // the app's handler reloads once for the chunk of an older version, and reports anything else; offline no reload brings the chunk
      if (navigator.onLine !== false) this.errorHandler.handleError(error);
    }
  }
}
