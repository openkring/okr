import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ActionSheetOptions, ActionSheetController, IonButton, IonButtons, IonCol, IonContent, IonGrid, IonHeader, IonIcon, IonLabel, IonMenuButton, IonPopover, IonRow, IonTitle, IonToolbar, IonNote } from '@ionic/angular';

import { ResponsibilityModel, RoleName } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { createActionSheetButton, createActionSheetOptions, error, keepDefaultTrue } from '@okr/shared-util-angular';
import { hasRole, contextMenuId } from '@okr/shared-util-core';

import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { AvatarDisplay } from '@okr/avatar-ui';

import { ResponsibilityStore } from './responsibility.store';

type ResponsibilitySortField = 'name' | 'responsible';

@Component({
  selector: 'okr-responsibility-list',
  standalone: true,
  imports: [
    SvgIconPipe,
    ListFilter, EmptyList, Menu, Spinner, AvatarDisplay,
    IonHeader, IonToolbar, IonButtons, IonButton, IonTitle, IonMenuButton, IonIcon,
    IonContent, IonLabel, IonPopover, IonNote, IonGrid, IonRow, IonCol,
  ],
  providers: [ResponsibilityStore],
  styles: [`
    ion-card-content { padding: 0px;}
    .clickable { cursor: pointer; user-select: none; }
  `],
  template: `
    <ion-header>
      @if(contextMenuName() !== 'disable') {
        <ion-toolbar color="secondary">
          @if(showMenu()) {
            <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
          }
          <ion-title>{{ count() }} {{ store.i18n.responsibilities() }}</ion-title>
          <ion-buttons slot="end">
            @if (menuItemsStore.canOpen(contextMenuName())) {
              <ion-button id="{{ popupId }}">
                <ion-icon slot="icon-only" src="{{'ellipsis-vertical' | svgIcon }}" />
              </ion-button>
              <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true" (ionPopoverDidDismiss)="onPopoverDismiss($event)">
                <ng-template>
                  <ion-content><okr-menu [menuName]="contextMenuName()" /></ion-content>
                </ng-template>
              </ion-popover>
            }
          </ion-buttons>
        </ion-toolbar>
      }

      <okr-list-filter (searchTermChanged)="store.setSearchTerm($event)" />
      <ion-toolbar color="primary" class="ion-hide-md-down">
        <ion-grid>
          <ion-row>
            <ion-col size="8" class="clickable" (click)="setSort('name')">
              <ion-label>{{ store.i18n.responsibility() }}{{ sortIcon('name') }}</ion-label>
            </ion-col>
            <ion-col size="2" class="clickable" (click)="setSort('responsible')">
              <ion-label>{{ store.i18n.responsible() }}{{ sortIcon('responsible') }}</ion-label>
            </ion-col>
            <ion-col size="2">
              <ion-label>{{ store.i18n.delegate() }}</ion-label>
            </ion-col>
          </ion-row>
        </ion-grid>
      </ion-toolbar>
    </ion-header>

    <ion-content>
      @if(isLoading()) {
        <okr-spinner />
      } @else {
        @if(filteredResponsibilities().length === 0) {
          <okr-empty-list [message]="store.i18n.empty()" />
        } @else {
          <ion-grid>
            @for(r of filteredResponsibilities(); track r.okey) {
              <ion-row (click)="showActions(r)">
                <ion-col size="8">
                    <ion-label>
                      <ion-note color="medium" style="font-size:0.75rem">{{ r.okey }}</ion-note>
                      <div>{{ r.name }}</div>
                    </ion-label>
                </ion-col>
                <ion-col size="2">
                  @if(r.responsibleAvatar; as resp) {
                    <okr-avatar-display class="ion-hide-md-down" [avatars]="[resp]" [showName]="true" />
                    <okr-avatar-display class="ion-hide-md-up" [avatars]="[resp]" [showName]="false" />
                  }
                </ion-col>
                <ion-col size="2">
                  @if(r.delegateAvatar; as del) {
                    <okr-avatar-display class="ion-hide-md-down" [avatars]="[del]" [showName]="true" />
                    <okr-avatar-display class="ion-hide-md-up" [avatars]="[del]" [showName]="false" />
                  }
                </ion-col>
              </ion-row>
            }
          </ion-grid>
        }
      }
    </ion-content>
  `,
})
export class ResponsibilityList {
  protected readonly menuItemsStore = inject(MenuItemsStore);
  protected readonly store = inject(ResponsibilityStore);
  private readonly actionSheetController = inject(ActionSheetController);

  public listId = input.required<string>();
  public contextMenuName = input.required<string>(); // the name of the context menu to use or 'disable' to disable the header toolbar with the context menu
  // keepDefaultTrue: withComponentInputBinding() would otherwise set this to undefined on standalone
  // routes (the route only binds listId/contextMenuName), which hides the main-menu hamburger.
  public showMenu = input(true, { transform: keepDefaultTrue });

  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  // sort state
  private sortField = signal<ResponsibilitySortField>('name');
  private sortAsc   = signal(true);

  protected filteredResponsibilities = computed(() => {
    const list = this.store.filteredResponsibilities() ?? [];
    const field = this.sortField();
    const dir   = this.sortAsc() ? 1 : -1;
    const responsible = (r: ResponsibilityModel) => `${r.responsibleAvatar?.name1 ?? ''} ${r.responsibleAvatar?.name2 ?? ''}`;
    return [...list].sort((a, b) => dir * (
      field === 'responsible' ? responsible(a).localeCompare(responsible(b)) :
                                (a.name ?? '').localeCompare(b.name ?? '')
    ));
  });
  protected count = computed(() => this.filteredResponsibilities().length);
  protected readonly popupId = contextMenuId('responsibility-list-menu');
  protected isLoading = computed(() => this.store.isLoading());

  constructor() {
    effect(() => {
      const listId = this.listId();
      untracked(() => this.store.setListId(listId));
    });
  }

  protected sortIcon(field: ResponsibilitySortField): string {
    if (this.sortField() !== field) return '';
    return this.sortAsc() ? ' ↑' : ' ↓';
  }

  protected setSort(field: ResponsibilitySortField): void {
    this.sortAsc.set(this.sortField() === field ? !this.sortAsc() : true);
    this.sortField.set(field);
  }

  public async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return; // dismissed without choosing an item (backdrop/escape) — not an error
    switch(selectedMethod) {
      case 'add':  await this.store.add(false); break;
      case 'exportRaw': await this.store.export("raw"); break;
      default: error(undefined, `ResponsibilityList.onPopoverDismiss: unknown method ${selectedMethod}`);
    }
  }

  protected async showActions(r: ResponsibilityModel): Promise<void> {
    const actionSheetOptions = createActionSheetOptions(this.store.i18n.as_title());
    this.addActionSheetButtons(actionSheetOptions, r);
    await this.executeActions(actionSheetOptions, r);
  }

  private addActionSheetButtons(actionSheetOptions: ActionSheetOptions, r: ResponsibilityModel): void {
    actionSheetOptions.buttons.push(createActionSheetButton('responsibility.edit', this.store.i18n.update(), this.imgixBaseUrl, 'edit'));
    if (this.store.vaultOffered(r)) {
      actionSheetOptions.buttons.push(createActionSheetButton('responsibility.vault', this.store.i18n.vault(), this.imgixBaseUrl, 'lock-closed'));
    }
    if (hasRole('admin', this.store.currentUser())) {
      actionSheetOptions.buttons.push(createActionSheetButton('responsibility.delete', this.store.i18n.delete(), this.imgixBaseUrl, 'trash'));
    }
    actionSheetOptions.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
  }

  private async executeActions(actionSheetOptions: ActionSheetOptions, r: ResponsibilityModel): Promise<void> {
    if (actionSheetOptions.buttons.length > 0) {
      const actionSheet = await this.actionSheetController.create(actionSheetOptions);
      await actionSheet.present();
      const { data } = await actionSheet.onDidDismiss();
      if (!data) return;
      switch (data.action) {
        case 'responsibility.edit':
          await this.store.edit(r, false);
          break;
        case 'responsibility.delete':
          await this.store.delete(r, false);
          break;
        case 'responsibility.vault':
          await this.store.openVault(r);
          break;
      }
    }
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.store.currentUser());
  }
}
