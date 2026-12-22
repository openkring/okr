import { Component, computed, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import { ActionSheetController, IonBadge, IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonMenuButton, IonPopover, IonTitle, IonToolbar } from '@ionic/angular';

import { PresentationModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { AlertService, AppNavigationService, createActionSheetButton, createActionSheetOptions, keepDefaultTrue, navigateByUrl } from '@okr/shared-util-angular';
import { contextMenuId } from '@okr/shared-util-core';

import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { canEditOnViewport } from '@okr/instruments-presentation-util';

import { PresentationStore } from './presentation.store';

/**
 * Smart list of presentations (`/presentation/:listId/:contextMenuName`). Header count + context
 * popover (add), per-row ActionSheet: «Präsentieren» for everybody; «Bearbeiten» (only on a viewport
 * wide enough to edit), «Einstellungen» and «Löschen» for content admins. Unpublished rows carry an
 * «Entwurf» badge (members never see them — the service lists only published ones for them).
 */
@Component({
  selector: 'okr-presentation-list',
  standalone: true,
  imports: [
    SvgIconPipe,
    Spinner, ListFilter, EmptyList, Menu,
    IonToolbar, IonHeader, IonButtons, IonTitle, IonMenuButton, IonButton, IonIcon,
    IonContent, IonList, IonItem, IonLabel, IonPopover, IonBadge,
  ],
  providers: [PresentationStore],
  template: `
    <ion-header>
      @if (contextMenuName() !== 'disable') {
        <ion-toolbar [color]="color()">
          @if (showMenuButton()) {
            <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
          }
          <ion-title>{{ filteredCount() }}/{{ totalCount() }} {{ store.i18n.plural() }}</ion-title>
          @if (store.canEdit()) {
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
      <okr-list-filter (searchTermChanged)="store.setSearchTerm($event)" />
    </ion-header>

    <ion-content>
      @if (store.isLoading()) {
        <okr-spinner />
      } @else {
        @if (filteredCount() === 0) {
          <okr-empty-list [message]="store.i18n.empty()" />
        } @else {
          <ion-list>
            @for (presentation of store.filteredPresentations(); track presentation.okey) {
              <ion-item button (click)="showActions(presentation)">
                <ion-icon slot="start" src="{{ 'presentation' | svgIcon }}" />
                <ion-label>
                  <h3>{{ presentation.name }}</h3>
                  <p>{{ presentation.description }}</p>
                </ion-label>
                @if (!presentation.isPublished) {
                  <ion-badge slot="end" color="medium">{{ store.i18n.draft() }}</ion-badge>
                }
              </ion-item>
            }
          </ion-list>
        }
      }
    </ion-content>
  `,
})
export class PresentationList {
  protected readonly menuItemsStore = inject(MenuItemsStore);
  protected readonly store = inject(PresentationStore);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly alertService = inject(AlertService);
  private readonly appNavigationService = inject(AppNavigationService);
  private readonly router = inject(Router);

  public readonly listId = input('all');
  public readonly contextMenuName = input.required<string>();
  public readonly color = input('secondary');
  // keepDefaultTrue: withComponentInputBinding() sets unbound route inputs to undefined.
  public readonly showMenuButton = input(true, { transform: keepDefaultTrue });

  protected readonly totalCount = computed(() => this.store.presentations().length);
  protected readonly filteredCount = computed(() => this.store.filteredPresentations().length);
  protected readonly popupId = contextMenuId('c_presentations_list');

  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  protected async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return;
    switch (selectedMethod) {
      case 'add': await this.store.add(); break;
      default: this.alertService.error(`PresentationList.onPopoverDismiss: unknown method ${selectedMethod}`);
    }
  }

  protected async showActions(presentation: PresentationModel): Promise<void> {
    const i18n = this.store.i18n;
    const options = createActionSheetOptions(i18n.as_title());
    options.buttons.push(createActionSheetButton('presentation.present', i18n.as_present(), this.imgixBaseUrl, 'play'));
    if (this.store.canEdit()) {
      if (canEditOnViewport(window.innerWidth)) {
        options.buttons.push(createActionSheetButton('presentation.edit', i18n.as_edit(), this.imgixBaseUrl, 'edit'));
      }
      options.buttons.push(createActionSheetButton('presentation.settings', i18n.as_settings(), this.imgixBaseUrl, 'settings'));
      options.buttons.push(createActionSheetButton('presentation.delete', i18n.as_delete(), this.imgixBaseUrl, 'trash'));
    }
    options.buttons.push(createActionSheetButton('cancel', i18n.cancel(), this.imgixBaseUrl, 'cancel'));

    const actionSheet = await this.actionSheetController.create(options);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    if (!data) return;
    switch (data.action) {
      case 'presentation.present': await this.open(`/presentation/${presentation.okey}`); break;
      case 'presentation.edit': await this.open(`/presentation/edit/${presentation.okey}`); break;
      case 'presentation.settings': await this.store.editMeta(presentation); break;
      case 'presentation.delete': await this.store.delete(presentation); break;
    }
  }

  /** Seeds the back-link history so the target page's back button returns to this list. */
  private async open(url: string): Promise<void> {
    this.appNavigationService.resetLinkHistory(this.router.url);
    this.appNavigationService.pushLink(url);
    await navigateByUrl(this.router, url);
  }
}
