import { Component, computed, inject, input } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { isAppRouteHref } from '@okr/cms-section-util';
import { Header, HeaderI18n } from '@okr/shared-ui';
import { SectionModel } from '@okr/shared-models';
import { AppStore } from '@okr/shared-feature';
import { dismissOverlay } from '@okr/shared-util-angular';

import { SectionDispatcher } from "./section-dispatcher";

@Component( {
  selector: 'okr-section-view-modal',
  standalone: true,
  imports: [
    IonContent,
    SectionDispatcher, Header
],
  template: `
    <okr-header [i18n]="headerI18n()" [isModal]="true" />
    <ion-content (click)="onClick($event)">
      <okr-section-dispatcher [section]="section()" [currentUser]="appStore.currentUser()" [editMode]="false" />
    </ion-content>
  `
} )
export class SectionViewModal {
  private readonly modalController = inject(ModalController);
  protected readonly appStore = inject(AppStore);

  // inputs
  public section = input.required<SectionModel>();
  public title = input.required<string>();

  // derived
  protected readonly headerI18n = computed(() => ({ title: this.title() } as HeaderI18n));

  /** the dispatcher has opened a link in the text (followTextLink): the modal must not stay on top of the new page */
  protected onClick(event: Event): void {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (event.defaultPrevented && isAppRouteHref(link?.getAttribute('href'))) this.close();
  }

  public close(): void {
    dismissOverlay(this.modalController, null, 'cancel');
  }
}
