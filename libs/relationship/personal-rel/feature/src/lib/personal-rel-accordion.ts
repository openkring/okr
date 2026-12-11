import { AsyncPipe } from '@angular/common';
import { Component, computed, effect, inject, input } from '@angular/core';
import { ActionSheetController, ActionSheetOptions, IonAccordion, IonAvatar, IonButton, IonCol, IonGrid, IonIcon, IonItem, IonLabel, IonList, IonRow } from '@ionic/angular';

import { PersonalRelModel, PersonModel, RoleName } from '@okr/shared-models';
import { FullNamePipe, SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ImgDirective } from '@okr/shared-ui';
import { coerceBoolean, hasRole, isOngoing } from '@okr/shared-util-core';

import { AvatarPipe } from '@okr/avatar-ui';
import { createActionSheetButton, createActionSheetOptions } from '@okr/shared-util-angular';
import { PersonalRelNamePipe } from '@okr/relationship-personal-rel-util';
import { PersonalRelStore } from './personal-rel.store';

@Component({
  selector: 'okr-personal-rel-accordion',
  standalone: true,
  imports: [
    ImgDirective, AsyncPipe, SvgIconPipe, AvatarPipe, FullNamePipe, PersonalRelNamePipe,
    EmptyList,
    IonAccordion, IonItem, IonLabel, IonIcon, IonList, IonButton,
    IonGrid, IonRow, IonCol, IonAvatar
  ],
  providers: [PersonalRelStore],
  styles: [`
    /* header actions take the header's text colour (contrast of its [color]), not a fixed secondary */
    ion-item[slot="header"] ion-button { --color: currentColor; }
    .header-icon {
      font-size: 20px;
      /* inherit the header item's text colour, i.e. the contrast of its [color] (white on primary) */
      color: inherit;
      margin-inline-end: 10px;
    }
    .list-avatar { margin-top: 0px; margin-bottom: 0px; width: 30px; height: 30px; }
  `],
  template: `
  <ion-accordion toggle-icon-slot="start" value="personalRels">
    <ion-item slot="header" [color]="color()">
      <ion-icon class="header-icon" src="{{ 'personal-rel' | svgIcon }}" />
      <ion-label>{{ accordionTitle() }}</ion-label>
      @if(!isReadOnly()) {
        <ion-button fill="clear" (click)="add()" size="default">
          <ion-icon slot="icon-only" src="{{'add-circle' | svgIcon }}" />
        </ion-button>
      }
    </ion-item>
    <div slot="content">
        @if(relsCount() === 0) {
        <okr-empty-list [message]="store.i18n.empty()" />
      } @else {
        <ion-list lines="inset">
          @for(personalRel of personalRels(); track $index) {
            <ion-grid (click)="showActions(personalRel)">
              <ion-row>
                <ion-col size="3" size-md="4">
                  <ion-item lines="none">
                    <ion-avatar slot="start" class="list-avatar">
                      <img okrImg src="{{ 'person.' + personalRel.subjectKey | avatar:'person' }}" alt="avatar of first person" />
                    </ion-avatar>
                    <ion-label class="ion-hide-md-down">{{personalRel.subjectFirstName | fullName:personalRel.subjectLastName}}</ion-label>
                  </ion-item>
                </ion-col>
                <ion-col size="6" size-md="4">
                  <ion-item lines="none">
                    <ion-label>{{ personalRel | personalRelName:types() | async }}</ion-label>
                  </ion-item>
                </ion-col>
                <ion-col size="3" size-md="4">
                  <ion-item lines="none">
                    <ion-avatar slot="start" class="list-avatar">
                      <img okrImg src="{{ 'person.' + personalRel.objectKey | avatar:'person' }}" alt="avatar of second person" />
                    </ion-avatar>
                    <ion-label class="ion-hide-md-down">{{personalRel.objectFirstName | fullName:personalRel.objectLastName}}</ion-label>
                  </ion-item> 
                </ion-col>
              </ion-row>
            </ion-grid>
          }
        </ion-list>
      }
    </div>
  </ion-accordion>
  `,
})
export class PersonalRelAccordion {
  protected readonly store = inject(PersonalRelStore);
  private actionSheetController = inject(ActionSheetController);

  public person = input.required<PersonModel>();
  public color = input('primary');
  public title = input<string | undefined>();
  public readOnly = input<boolean>(true);
  protected isReadOnly = computed(() => coerceBoolean(this.readOnly()));

  protected personalRels = computed(() => this.store.allPersonalRels());  // tbd: better define: a) all, b) open c) current year ...
  protected relsCount = computed(() => this.personalRels().length);
  protected types = computed(() => this.store.appStore.getCategory('personalrel_type'));
  protected accordionTitle = computed(() => this.title() ?? this.store.i18n.personalRels());

  private imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  constructor() {
    effect(() => {
      if (this.person()) {
        this.store.setPerson(this.person());
      }
    });
    effect(() => this.store.setShowMode(hasRole('admin')));
  }

  /******************************* actions *************************************** */
  protected async add(): Promise<void> {
    await this.store.add(false);
  }

  /**
   * Displays an ActionSheet with all possible actions on a Personal Relationship. Only actions are shown, that the user has permission for.
   * After user selected an action this action is executed.
   * @param personalRel 
   */
  protected async showActions(personalRel: PersonalRelModel): Promise<void> {
    if (this.readOnly() === false) {
      const actionSheetOptions = createActionSheetOptions(this.store.i18n.as_title());
      this.addActionSheetButtons(actionSheetOptions, personalRel);
      await this.executeActions(actionSheetOptions, personalRel);
    }
  }

  /**
   * Fills the ActionSheet with all possible actions, considering the user permissions.
   * @param personalRel 
   */
  private addActionSheetButtons(actionSheetOptions: ActionSheetOptions, personalRel: PersonalRelModel): void {
    if (!this.readOnly()) {
      actionSheetOptions.buttons.push(createActionSheetButton('relationship.edit', this.store.i18n.update(), this.imgixBaseUrl, 'edit'));
      if (isOngoing(personalRel.validTo)) {
        actionSheetOptions.buttons.push(createActionSheetButton('relationship.end', this.store.i18n.end(), this.imgixBaseUrl, 'stop-circle'));
      }
      actionSheetOptions.buttons.push(createActionSheetButton('relationship.view', this.store.i18n.view(), this.imgixBaseUrl, 'eye-on'));
      actionSheetOptions.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
    }
    if (hasRole('admin', this.store.appStore.currentUser())) {
      actionSheetOptions.buttons.push(createActionSheetButton('relationship.delete', this.store.i18n.delete(), this.imgixBaseUrl, 'trash'));
    }
    if (actionSheetOptions.buttons.length === 1) { // only cancel button
      actionSheetOptions.buttons = [];
    }
  }

  /**
   * Displays the ActionSheet, waits for the user to select an action and executes the selected action.
   * @param actionSheetOptions 
   * @param personalRel 
   */
  private async executeActions(actionSheetOptions: ActionSheetOptions, personalRel: PersonalRelModel): Promise<void> {
    if (actionSheetOptions.buttons.length > 0) {
      const actionSheet = await this.actionSheetController.create(actionSheetOptions);
      await actionSheet.present();
      const { data } = await actionSheet.onDidDismiss();
      if (!data) return;
      switch (data.action) {
        case 'relationship.delete':
          await this.store.delete(personalRel, this.readOnly());
          break;
        case 'relationship.edit':
          await this.store.edit(personalRel, this.readOnly());
          break;
        case 'relationship.view':
          await this.store.edit(personalRel, true);
          break;
        case 'relationship.end':
          await this.store.end(personalRel, this.readOnly());
          break;
      }
    }
  }

  /******************************* helpers *************************************** */
  protected hasRole(role?: RoleName): boolean {
    return hasRole(role, this.store.currentUser());
  }

  protected isOngoing(personalRel: PersonalRelModel): boolean {
    return isOngoing(personalRel.validTo);
  }
}
