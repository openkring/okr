import { Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import {
  ActionSheetController, IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonMenuButton, IonNote,
  IonTitle, IonToolbar,
} from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { createActionSheetButton, createActionSheetOptions } from '@okr/shared-util-angular';
import { UHU_MODERATION_URL } from '@okr/social-uhu-util';

import { UhuStore } from './uhu.store';

/**
 * UHU home — route `uhu` (spec 1.188 §14.1): «Hilfe finden», «Meine Anfragen», the one line that explains
 * the feature, «Bibliothek» (the help library) and «Mein Helferprofil» in the context menu.
 */
@Component({
  selector: 'okr-uhu-home-page',
  standalone: true,
  imports: [IonHeader, IonToolbar, IonButtons, IonMenuButton, IonButton, IonTitle, IonIcon, IonContent, IonList, IonItem, IonLabel, IonNote, SvgIconPipe],
  providers: [UhuStore],
  styles: [`
    .line { display: block; padding: 16px; }
    .title { display: inline-flex; align-items: center; gap: 8px; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>
          <span class="title"><ion-icon src="{{ 'owl' | svgIcon }}" aria-hidden="true" />{{ store.i18n.title() }}</span>
        </ion-title>
        @if (store.enabled() || store.isModerator()) {
          <ion-buttons slot="end">
            <ion-button (click)="showMenu()">
              <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
            </ion-button>
          </ion-buttons>
        }
      </ion-toolbar>
    </ion-header>
    <ion-content>
      @if (!store.enabled()) {
        <ion-note class="line">{{ store.i18n.not_enabled() }}</ion-note>
      } @else {
        <ion-note class="line">{{ store.i18n.home_line() }}</ion-note>
        <ion-list lines="inset">
          <ion-item button [detail]="true" (click)="go('helpers')">
            <ion-icon slot="start" src="{{ 'search' | svgIcon }}" />
            <ion-label>{{ store.i18n.find_help() }}</ion-label>
          </ion-item>
          <ion-item button [detail]="true" (click)="go('requests')">
            <ion-icon slot="start" src="{{ 'chatbubbles' | svgIcon }}" />
            <ion-label>{{ store.i18n.my_requests() }}</ion-label>
          </ion-item>
          <ion-item button [detail]="true" (click)="go('library')">
            <ion-icon slot="start" src="{{ 'document' | svgIcon }}" />
            <ion-label>{{ store.i18n.library() }}</ion-label>
          </ion-item>
        </ion-list>
      }
    </ion-content>
  `,
})
export class UhuHomePage {
  protected readonly store = inject(UhuStore);
  private readonly router = inject(Router);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  protected async go(page: 'helpers' | 'requests' | 'library'): Promise<void> {
    await this.router.navigateByUrl(`/private/uhu/${page}`);
  }

  /**
   * the context menu: one profile entry per level — «Allgemein (alle Vereine)» (1LS) and «In unserem Verein» (2LS:
   * an admin's default profile or a member's opt-in) — and for a moderator (the operator or `roles.uhuModerator`) the
   * moderation page
   */
  protected async showMenu(): Promise<void> {
    const options = createActionSheetOptions(this.store.i18n.my_profile());
    if (this.store.enabled()) {
      options.buttons.push(createActionSheetButton('uhu.profile.1ls', this.store.i18n.profile_general(), this.imgixBaseUrl, 'person'));
      options.buttons.push(createActionSheetButton('uhu.profile.2ls', this.store.i18n.profile_club(), this.imgixBaseUrl, 'people'));
    }
    if (this.store.isModerator()) {
      options.buttons.push(createActionSheetButton('uhu.moderation', this.store.i18n.moderation_page_title(), this.imgixBaseUrl, 'flag'));
    }
    options.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
    const actionSheet = await this.actionSheetController.create(options);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    switch (data?.action) {
      case 'uhu.profile.1ls': await this.store.editProfile('1ls'); break;
      case 'uhu.profile.2ls': await this.store.editProfile('2ls'); break;
      case 'uhu.moderation': await this.router.navigateByUrl(UHU_MODERATION_URL); break;
    }
  }
}
