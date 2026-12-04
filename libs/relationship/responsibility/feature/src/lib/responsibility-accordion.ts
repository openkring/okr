import { Component, computed, effect, inject, input, untracked } from '@angular/core';
import { ActionSheetOptions, ActionSheetController, IonAccordion, IonAccordionGroup, IonButton, IonIcon, IonItem, IonLabel, IonList } from '@ionic/angular';

import { ResponsibilityModel, RoleName } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { createActionSheetButton, createActionSheetOptions } from '@okr/shared-util-angular';
import { hasRole } from '@okr/shared-util-core';
import { ResponsibilityStore } from './responsibility.store';

@Component({
  selector: 'okr-responsibilities-accordion',
  standalone: true,
  imports: [
    SvgIconPipe,
    IonAccordion, IonAccordionGroup, IonList, IonItem, IonLabel, IonButton, IonIcon,
  ],
  providers: [ResponsibilityStore],
  styles: [`
    /* header actions take the header's text colour (contrast of its [color]), not a fixed secondary */
    ion-item[slot="header"] ion-button { --color: currentColor; }
  `],
  template: `
    <ion-accordion-group>
      <ion-accordion value="responsibilities">
        <ion-item slot="header" [color]="color()">
          <ion-label>{{ title() }}</ion-label>
          @if(canAdd()) {
            <ion-button slot="end" fill="clear" (click)="onAdd($event)">
              <ion-icon slot="icon-only" src="{{'add-circle' | svgIcon }}" />
            </ion-button>
          }
        </ion-item>
        <ion-list slot="content">
          @for(r of store.filteredResponsibilities(); track r.okey) {
            <ion-item (click)="onRowClick(r)">
              <ion-label>
                <h3>{{ r.okey }}</h3>
                <p>{{ r.name }}</p>
              </ion-label>
            </ion-item>
          }
          @empty {
            <ion-item><ion-label color="medium">{{ store.i18n.list_empty_short() }}</ion-label></ion-item>
          }
        </ion-list>
      </ion-accordion>
    </ion-accordion-group>
  `,
})
// shows the responsibilities of a person r_responsibleKey
export class ResponsibilityAccordion {
  protected readonly store = inject(ResponsibilityStore);
  private readonly actionSheetController = inject(ActionSheetController);

  public key = input.required<string>();
  public color = input('');
  public title = input(this.store.i18n.responsibilities());
  public readOnly = input(true);

  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  protected canAdd = computed(() => !this.readOnly() && hasRole('privileged', this.store.currentUser()));

  constructor() {
    effect(() => {
      untracked(() => this.store.setListId(`r_${this.key()}`));
    });
  }

  protected async onAdd(event: Event): Promise<void> {
    event.stopPropagation();
    await this.store.add(!this.readOnly() ? false : true);
  }

  protected async onRowClick(r: ResponsibilityModel): Promise<void> {
    const actionSheetOptions = createActionSheetOptions(this.store.i18n.as_title());
    this.addActionSheetButtons(actionSheetOptions, r);
    await this.executeActions(actionSheetOptions, r);
  }

  private addActionSheetButtons(actionSheetOptions: ActionSheetOptions, r: ResponsibilityModel): void {
    actionSheetOptions.buttons.push(createActionSheetButton('view', this.store.i18n.view(), this.imgixBaseUrl, 'eye-on'));
    if (!this.readOnly()) {
      actionSheetOptions.buttons.push(createActionSheetButton('edit', this.store.i18n.update(), this.imgixBaseUrl, 'edit'));
    }
    if (this.store.vaultOffered(r)) {
      actionSheetOptions.buttons.push(createActionSheetButton('vault', this.store.i18n.vault(), this.imgixBaseUrl, 'lock-closed'));
    }
    if (hasRole('admin', this.store.currentUser())) {
      actionSheetOptions.buttons.push(createActionSheetButton('delete', this.store.i18n.delete(), this.imgixBaseUrl, 'trash'));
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
        case 'view':
          await this.store.edit(r, true);
          break;
        case 'edit':
          await this.store.edit(r, false);
          break;
        case 'delete':
          await this.store.delete(r, false);
          break;
        case 'vault':
          await this.store.openVault(r);
          break;
      }
    }
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.store.currentUser());
  }
}
