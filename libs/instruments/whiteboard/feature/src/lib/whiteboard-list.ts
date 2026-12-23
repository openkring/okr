import { Component, computed, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import { ActionSheetController, ModalController, IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonMenuButton, IonPopover, IonTitle, IonToolbar } from '@ionic/angular';

import { RoleName, WhiteboardModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { AlertService, createActionSheetButton, createActionSheetOptions, keepDefaultTrue } from '@okr/shared-util-angular';
import { hasRole, contextMenuId, publicAppOrigin } from '@okr/shared-util-core';
import { canEditBoard } from '@okr/instruments-whiteboard-util';
import { I18nService } from '@okr/shared-i18n';
import { QR_CODE_I18N_KEYS } from '@okr/instruments-qr-code-util';

import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';

import { WhiteboardStore } from './whiteboard.store';

/**
 * Smart list of whiteboards. Header count + context popover (add), per-item ActionSheet
 * (open / edit / delete). Tapping "open" navigates to the full-page canvas editor. Mirrors
 * `FolderList`; the store is component-provided (see the store↔modal DI contract).
 */
@Component({
  selector: 'okr-whiteboard-list',
  standalone: true,
  imports: [
    SvgIconPipe,
    Spinner, ListFilter, EmptyList, Menu,
    IonToolbar, IonHeader, IonButtons, IonTitle, IonMenuButton, IonButton, IonIcon,
    IonContent, IonList, IonItem, IonLabel, IonPopover,
  ],
  providers: [WhiteboardStore],
  template: `
    <ion-header>
      @if (contextMenuName() !== 'disable') {
        <ion-toolbar [color]="color()">
          @if (showMenuButton()) {
            <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
          }
          <ion-title>{{ filteredCount() }}/{{ totalCount() }} {{ store.i18n.plural() }}</ion-title>
          @if (!readOnly()) {
            <ion-buttons slot="end">
              @if (menuItemsStore.canOpen(contextMenuName())) {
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
              }
            </ion-buttons>
          }
        </ion-toolbar>
      }
      <okr-list-filter (searchTermChanged)="onSearchTermChange($event)" />
    </ion-header>

    <ion-content>
      @if (isLoading()) {
        <okr-spinner />
      } @else {
        @if (filteredCount() === 0) {
          <okr-empty-list [message]="store.i18n.empty()" />
        } @else {
          <ion-list>
            @for (whiteboard of filteredWhiteboards(); track whiteboard.okey) {
              <ion-item button (click)="showActions(whiteboard)">
                <ion-icon slot="start" src="{{ 'easel' | svgIcon }}" />
                <ion-label>
                  <h3>{{ whiteboard.name }}</h3>
                  <p>{{ whiteboard.description }}</p>
                </ion-label>
              </ion-item>
            }
          </ion-list>
        }
      }
    </ion-content>
  `,
})
export class WhiteboardList {
  protected readonly menuItemsStore = inject(MenuItemsStore);
  protected readonly store = inject(WhiteboardStore);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly modalController = inject(ModalController);
  private readonly qrI18n = inject(I18nService).translateAll({ link_action: QR_CODE_I18N_KEYS.link_action });
  private readonly alertService = inject(AlertService);
  private readonly router = inject(Router);

  public readonly contextMenuName = input.required<string>();
  public color = input('secondary');
  // keepDefaultTrue: withComponentInputBinding() would otherwise set this to undefined on standalone
  // routes (the route only binds listId/contextMenuName), which hides the main-menu hamburger.
  public showMenuButton = input(true, { transform: keepDefaultTrue });

  protected readonly filteredWhiteboards = computed(() => this.store.filteredWhiteboards());
  protected readonly totalCount = computed(() => this.store.whiteboards().length);
  protected readonly filteredCount = computed(() => this.filteredWhiteboards().length);
  protected readonly isLoading = computed(() => this.store.isLoading());
  protected readonly currentUser = computed(() => this.store.currentUser());
  protected readonly readOnly = computed(() => !hasRole('contentAdmin', this.currentUser()) && !hasRole('privileged', this.currentUser()));
  protected readonly popupId = contextMenuId('c_whiteboards_list');

  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  protected onSearchTermChange(searchTerm: string): void {
    this.store.setSearchTerm(searchTerm);
  }

  protected async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return;
    switch (selectedMethod) {
      case 'add': await this.store.add(); break;
      default: this.alertService.error(`WhiteboardList.onPopoverDismiss: unknown method ${selectedMethod}`);
    }
  }

  protected async showActions(whiteboard: WhiteboardModel): Promise<void> {
    const options = createActionSheetOptions(this.store.i18n.as_title());
    options.buttons.push(createActionSheetButton('whiteboard.open', this.store.i18n.as_open(), this.imgixBaseUrl, 'eye-on'));
    options.buttons.push(createActionSheetButton('whiteboard.qrCode', this.qrI18n.link_action(), this.imgixBaseUrl, 'qrcode'));
    const user = this.currentUser();
    const mayEdit = canEditBoard(whiteboard, user?.personKey, user?.roles);
    if (mayEdit) {
      options.buttons.push(createActionSheetButton('whiteboard.edit', this.store.i18n.as_edit(), this.imgixBaseUrl, 'edit'));
    }
    if (hasRole('admin', this.currentUser())) {
      options.buttons.push(createActionSheetButton('whiteboard.delete', this.store.i18n.as_delete(), this.imgixBaseUrl, 'trash'));
    }
    if (hasRole('registered', this.currentUser())) {
      options.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
    }

    const actionSheet = await this.actionSheetController.create(options);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    if (!data) return;
    switch (data.action) {
      case 'whiteboard.open': await this.open(whiteboard); break;
      case 'whiteboard.edit': await this.store.editMeta(whiteboard, !mayEdit); break;
      case 'whiteboard.delete': await this.store.delete(whiteboard); break;
      case 'whiteboard.qrCode': await this.showQrCode(whiteboard); break;
    }
  }

  /** The QR code of the whiteboard's detail page (spec 3.66). The QR lib is loaded on demand, not with this list. */
  private async showQrCode(whiteboard: WhiteboardModel): Promise<void> {
    const { openQrCodeForModel } = await import('@okr/instruments-qr-code-feature');
    const appStore = this.store.appStore;
    await openQrCodeForModel(this.modalController, {
      origin: publicAppOrigin(appStore.appConfig().appDomain, appStore.tenantId()),
      modelType: 'whiteboard', okey: whiteboard.okey, caption: whiteboard.name,
    });
  }

  private async open(whiteboard: WhiteboardModel): Promise<void> {
    await this.router.navigate(['/whiteboard', whiteboard.okey]);
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }
}
