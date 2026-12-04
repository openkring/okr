import { Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import {
  ActionSheetController, IonBadge, IonButtons, IonContent, IonHeader, IonItem, IonItemDivider, IonLabel, IonList, IonMenuButton, IonSegment,
  IonSegmentButton, IonTitle, IonToolbar,
} from '@ionic/angular';

import { UhuRequestModel } from '@okr/shared-models';
import { EmptyList, Spinner } from '@okr/shared-ui';
import { createActionSheetButton, createActionSheetOptions } from '@okr/shared-util-angular';

import { UhuRequestSegment, UhuRowAction, UhuStore, uhuActionLabel, uhuStateLabel } from './uhu.store';

const ACTION_ICONS: Record<UhuRowAction, string> = {
  accept: 'checkbox-circle', decline: 'remove-circle', cancel: 'undo', done: 'checkbox-circle-double', thank: 'heart',
  rate: 'star', report: 'flag', open_chat: 'chatbubbles', give_contact: 'mail',
};

/**
 * «Meine Anfragen» — route `uhu/requests` (spec 1.188 §14.4). Segments «Ich frage» / «Ich helfe», grouped by
 * state. The ActionSheet offers `getUhuRequestActions` plus «Chat öffnen» and «Kontakt angeben».
 */
@Component({
  selector: 'okr-uhu-request-list',
  standalone: true,
  imports: [
    Spinner, EmptyList,
    IonHeader, IonToolbar, IonButtons, IonMenuButton, IonTitle, IonContent, IonSegment, IonSegmentButton, IonLabel, IonList, IonItem, IonItemDivider, IonBadge,
  ],
  providers: [UhuStore],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ store.requestsOfSegment().length }} {{ store.i18n.my_requests() }}</ion-title>
      </ion-toolbar>
      <ion-toolbar>
        <ion-segment [value]="store.requestSegment()" (ionChange)="onSegmentChange($event.detail.value)">
          <ion-segment-button value="asking"><ion-label>{{ store.i18n.segment_asking() }}</ion-label></ion-segment-button>
          <ion-segment-button value="helping"><ion-label>{{ store.i18n.segment_helping() }}</ion-label></ion-segment-button>
        </ion-segment>
      </ion-toolbar>
    </ion-header>
    <ion-content>
      @if (!store.enabled()) {
        <okr-empty-list [message]="store.i18n.not_enabled()" />
      } @else if (store.isLoadingRequests()) {
        <okr-spinner />
      } @else if (store.requestGroups().length === 0) {
        <okr-empty-list [message]="store.i18n.empty_requests()" />
      } @else {
        <ion-list lines="inset">
          @for (group of store.requestGroups(); track group.state) {
            <ion-item-divider color="light">
              <ion-label>{{ stateLabel(group.state) }}</ion-label>
              <ion-badge slot="end" color="medium">{{ group.requests.length }}</ion-badge>
            </ion-item-divider>
            @for (request of group.requests; track request.okey) {
              <ion-item button [detail]="false" (click)="showActions(request)">
                <ion-label>
                  <h2>{{ request.title }}</h2>
                  <p>{{ otherName(request) }}</p>
                </ion-label>
              </ion-item>
            }
          }
        </ion-list>
      }
    </ion-content>
  `,
})
export class UhuRequestList {
  protected readonly store = inject(UhuStore);
  private readonly router = inject(Router);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  protected stateLabel = (state: UhuRequestModel['state']): string => uhuStateLabel(this.store.i18n, state);

  protected otherName(request: UhuRequestModel): string {
    return this.store.requestSegment() === 'asking' ? request.helperName : request.requesterName;
  }

  protected onSegmentChange(value: string | number | undefined): void {
    if (value === 'asking' || value === 'helping') this.store.setRequestSegment(value as UhuRequestSegment);
  }

  protected async showActions(request: UhuRequestModel): Promise<void> {
    const actor = this.store.requestSegment() === 'asking' ? 'requester' : 'helper';
    const actions = await this.store.actionsFor(request, actor);
    const options = createActionSheetOptions(request.title);
    options.buttons.push(createActionSheetButton('uhu.details', this.store.i18n.request_title(), this.imgixBaseUrl, 'eye-on'));
    for (const action of actions) {
      options.buttons.push(createActionSheetButton(`uhu.${action === 'cancel' ? 'withdraw' : action}`, // a name ending in «cancel» would get the cancel role
         uhuActionLabel(this.store.i18n, action), this.imgixBaseUrl, ACTION_ICONS[action]));
    }
    options.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
    const actionSheet = await this.actionSheetController.create(options);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    const name: string = typeof data?.action === 'string' ? data.action : '';
    if (name === 'uhu.details') {
      await this.router.navigateByUrl(`/private/uhu/requests/${request.okey}`);
      return;
    }
    if (!name.startsWith('uhu.')) return;
    const chosen = name === 'uhu.withdraw' ? 'cancel' : name.slice(4);
    if ((actions as string[]).includes(chosen)) await this.store.runAction(request, chosen as UhuRowAction);
  }
}
