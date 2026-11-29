import { Component, computed, effect, inject, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonMenuButton, IonTitle, IonToolbar } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, Spinner } from '@okr/shared-ui';
import { navigateByUrl } from '@okr/shared-util-angular';

import { MarketplaceStore } from './marketplace.store';

/**
 * The tenant's boards — route `marketplace` (spec 1.183 §16). With exactly one board the page steps straight into
 * it (replacing itself in the history, so «zurück» does not bounce) — except for tenant admins, who add boards here.
 */
@Component({
  selector: 'okr-marketplace-boards-page',
  standalone: true,
  imports: [
    SvgIconPipe, Spinner, EmptyList,
    IonHeader, IonToolbar, IonButtons, IonButton, IonMenuButton, IonTitle, IonIcon, IonContent, IonList, IonItem, IonLabel,
  ],
  providers: [MarketplaceStore],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ i18n().page_boards }}</ion-title>
        <ion-buttons slot="end">
          <ion-button (click)="openMine()">
            <ion-icon slot="icon-only" src="{{ 'list' | svgIcon }}" />
          </ion-button>
          @if (isTenantAdmin()) {
            <ion-button (click)="store.editBoard()">
              <ion-icon slot="icon-only" src="{{ 'add' | svgIcon }}" />
            </ion-button>
          }
        </ion-buttons>
      </ion-toolbar>
    </ion-header>
    <ion-content>
      @if (store.boardsResource.isLoading()) {
        <okr-spinner />
      } @else if (store.boards().length === 0) {
        <okr-empty-list [message]="i18n().page_no_boards" />
      } @else {
        <ion-list lines="inset">
          @for (board of store.boards(); track board.okey) {
            <ion-item button [detail]="true" (click)="open(board.okey)">
              <ion-label>
                <h2>{{ board.name }}</h2>
                @if (board.description) {
                  <p>{{ board.description }}</p>
                }
              </ion-label>
            </ion-item>
          }
        </ion-list>
      }
    </ion-content>
  `,
})
export class MarketplaceBoardsPage {
  protected readonly store = inject(MarketplaceStore);
  private readonly router = inject(Router);

  protected readonly i18n = this.store.i18n;
  protected readonly isTenantAdmin = computed(() => this.store.actions.isTenantAdmin());

  constructor() {
    effect(() => {
      const boards = this.store.boards();
      // a tenant admin stays here: this page is where they add the next board
      if (this.store.boardsResource.isLoading() || boards.length !== 1 || this.isTenantAdmin()) return;
      untracked(() => void this.router.navigateByUrl(`/private/marketplace/${boards[0].okey}`, { replaceUrl: true }));
    });
  }

  protected async open(boardKey: string): Promise<void> {
    await navigateByUrl(this.router, `/private/marketplace/${boardKey}`);
  }

  protected async openMine(): Promise<void> {
    await navigateByUrl(this.router, '/private/marketplace/mine');
  }
}
