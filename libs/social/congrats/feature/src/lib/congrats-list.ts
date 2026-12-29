import { Component, computed, effect, inject, input } from '@angular/core';
import { ActionSheetController, IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonMenuButton, IonPopover, IonTitle, IonToolbar } from '@ionic/angular';

import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { CongratsModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { AlertService, createActionSheetButton, createActionSheetOptions, keepDefaultTrue } from '@okr/shared-util-angular';
import { contextMenuId, convertDateFormatToString, DateFormat, fill } from '@okr/shared-util-core';

import { CongratsStore } from './congrats.store';

/**
 * The celebration cards (spec 1.251). `my` is the archive of the recipient: own cards and those somebody opened for them.
 * `authored` holds the cards the user prepared for others; only there the context menu adds one.
 */
@Component({
  selector: 'okr-congrats-list',
  standalone: true,
  imports: [
    SvgIconPipe, Spinner, ListFilter, EmptyList, Menu,
    IonToolbar, IonHeader, IonButtons, IonTitle, IonMenuButton, IonButton, IonIcon, IonContent, IonList, IonItem, IonLabel, IonPopover,
  ],
  providers: [CongratsStore],
  template: `
    <ion-header>
      @if (contextMenuName() !== 'disable') {
        <ion-toolbar [color]="color()">
          @if (showMenuButton()) {
            <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
          }
          <ion-title>{{ filteredCount() }}/{{ totalCount() }} {{ isAuthored() ? store.i18n.plural_authored() : store.i18n.plural() }}</ion-title>
          @if (isAuthored() && menuItemsStore.canOpen(contextMenuName())) {
            <ion-buttons slot="end">
              <ion-button id="{{ popupId }}">
                <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
              </ion-button>
              <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true" (ionPopoverDidDismiss)="onPopoverDismiss($event)">
                <ng-template>
                  <ion-content>
                    <okr-menu [menuName]="contextMenuName()" />
                  </ion-content>
                </ng-template>
              </ion-popover>
            </ion-buttons>
          }
        </ion-toolbar>
      }
      <okr-list-filter (searchTermChanged)="store.setSearchTerm($event)" />
    </ion-header>

    <ion-content>
      @if (store.cardsResource.isLoading()) {
        <okr-spinner />
      } @else if (filteredCount() === 0) {
        <okr-empty-list [message]="isAuthored() ? store.i18n.empty_authored() : store.i18n.empty()" />
      } @else {
        <ion-list>
          @for (card of store.filteredCards(); track card.okey) {
            <ion-item button (click)="showActions(card)">
              <ion-icon slot="start" src="{{ 'gift' | svgIcon }}" />
              <ion-label>
                <h3>{{ card.title }}</h3>
                <p>{{ personLine(card) }}</p>
                <p>{{ dateLine(card) }}</p>
              </ion-label>
            </ion-item>
          }
        </ion-list>
      }
    </ion-content>
  `,
})
export class CongratsList {
  protected readonly menuItemsStore = inject(MenuItemsStore);
  protected readonly store = inject(CongratsStore);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly alertService = inject(AlertService);

  public readonly listId = input.required<string>();
  public readonly contextMenuName = input.required<string>();
  public readonly color = input('secondary');
  // keepDefaultTrue: withComponentInputBinding() would otherwise set this to undefined on standalone routes
  public readonly showMenuButton = input(true, { transform: keepDefaultTrue });

  protected readonly isAuthored = computed(() => this.store.listId() === 'authored');
  protected readonly totalCount = computed(() => this.store.cards().length);
  protected readonly filteredCount = computed(() => this.store.filteredCards().length);
  protected readonly popupId = contextMenuId('c_congrats_list');

  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  constructor() {
    effect(() => this.store.setListId(this.listId()));
  }

  protected async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return;
    if (selectedMethod === 'add') await this.store.add();
    else this.alertService.error(`CongratsList.onPopoverDismiss: unknown method ${selectedMethod}`);
  }

  protected personLine(card: CongratsModel): string {
    return this.isAuthored() ? fill(this.store.i18n.to(), { name: card.recipientName }) : fill(this.store.i18n.from(), { name: card.authorName });
  }

  protected dateLine(card: CongratsModel): string {
    const text = card.delivered ? this.store.i18n.delivered() : this.store.i18n.waiting();
    return fill(text, { date: convertDateFormatToString(card.date, DateFormat.StoreDate, DateFormat.ViewDate) });
  }

  protected async showActions(card: CongratsModel): Promise<void> {
    const i18n = this.store.i18n;
    const options = createActionSheetOptions(i18n.as_title());
    const add = (action: string, label: string, icon: string): void => {
      options.buttons.push(createActionSheetButton(action, label, this.imgixBaseUrl, icon));
    };
    const isOwner = this.store.isOwner(card);
    const mayEdit = this.store.mayEdit(card);
    add('congrats.open', i18n.as_open(), 'eye-on');
    if (mayEdit) add('congrats.edit', i18n.as_edit(), 'edit');
    if (isOwner) {
      add('congrats.access', i18n.as_access(), 'people');
      add('congrats.share', i18n.as_share(), 'share');
    }
    if (isOwner || mayEdit) add('congrats.delete', i18n.as_delete(), 'trash');
    add('cancel', i18n.cancel(), 'cancel');

    const actionSheet = await this.actionSheetController.create(options);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    switch (data?.action) {
      case 'congrats.open': await this.store.open(card); break;
      case 'congrats.edit': await this.store.edit(card); break;
      case 'congrats.access': await this.store.changeAccess(card); break;
      case 'congrats.share': await this.store.shareAsFile(card); break;
      case 'congrats.delete': await this.store.delete(card); break;
    }
  }
}
