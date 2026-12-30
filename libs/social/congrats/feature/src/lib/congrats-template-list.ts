import { Component, inject, input } from '@angular/core';
import { ActionSheetController, IonButtons, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonMenuButton, IonTitle, IonToolbar } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { Spinner } from '@okr/shared-ui';
import { createActionSheetButton, createActionSheetOptions, keepDefaultTrue } from '@okr/shared-util-angular';

import { CongratsTemplateStore } from './congrats-template.store';

/** The card templates of the app. The row is always there; the first edit creates the template. */
@Component({
  selector: 'okr-congrats-template-list',
  standalone: true,
  imports: [SvgIconPipe, Spinner, IonToolbar, IonHeader, IonButtons, IonTitle, IonMenuButton, IonIcon, IonContent, IonList, IonItem, IonLabel],
  providers: [CongratsTemplateStore],
  template: `
    <ion-header>
      <ion-toolbar [color]="color()">
        @if (showMenuButton()) {
          <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        }
        <ion-title>{{ store.i18n.template_title() }}</ion-title>
      </ion-toolbar>
    </ion-header>
    <ion-content>
      @if (store.templateResource.isLoading()) {
        <okr-spinner />
      } @else {
        <ion-list>
          <ion-item button (click)="showActions()">
            <ion-icon slot="start" src="{{ 'gift' | svgIcon }}" />
            <ion-label>
              <h3>{{ store.i18n.template_birthday() }}</h3>
              <p>{{ store.templateResource.value()?.isActive ? store.i18n.template_on() : store.i18n.template_off() }}</p>
            </ion-label>
          </ion-item>
        </ion-list>
      }
    </ion-content>
  `,
})
export class CongratsTemplateList {
  protected readonly store = inject(CongratsTemplateStore);
  private readonly actionSheetController = inject(ActionSheetController);

  public readonly color = input('secondary');
  // keepDefaultTrue: withComponentInputBinding() would otherwise set this to undefined on standalone routes
  public readonly showMenuButton = input(true, { transform: keepDefaultTrue });

  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  protected async showActions(): Promise<void> {
    const i18n = this.store.i18n;
    const template = this.store.templateResource.value();
    const options = createActionSheetOptions(i18n.as_title());
    const add = (action: string, label: string, icon: string): void => {
      options.buttons.push(createActionSheetButton(action, label, this.imgixBaseUrl, icon));
    };
    add('template.edit', i18n.template_edit(), 'edit');
    if (template) {
      add('template.female', i18n.template_test_female(), 'gift');
      add('template.male', i18n.template_test_male(), 'gift');
    }
    add('cancel', i18n.cancel(), 'cancel');

    const actionSheet = await this.actionSheetController.create(options);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    if (data?.action === 'template.edit') await this.store.edit();
    else if (template && data?.action === 'template.female') await this.store.sendTest(template, 'female');
    else if (template && data?.action === 'template.male') await this.store.sendTest(template, 'male');
  }
}
