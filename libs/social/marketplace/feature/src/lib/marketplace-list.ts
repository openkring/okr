import { AsyncPipe } from '@angular/common';
import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import {
  IonBadge, IonButton, IonButtons, IonChip, IonCol, IonContent, IonGrid, IonHeader, IonIcon, IonLabel, IonMenuButton, IonNote,
  IonPopover, IonRow, IonSegment, IonSegmentButton, IonTitle, IonToolbar,
} from '@ionic/angular';

import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { TranslatePipe } from '@okr/shared-i18n';
import { ListingDirection, ListingModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { AlertService, navigateByUrl } from '@okr/shared-util-angular';
import { contextMenuId, getItemLabel } from '@okr/shared-util-core';
import { ListingCard } from '@okr/social-marketplace-ui';
import { getListingPath } from '@okr/social-marketplace-util';

import { MARKETPLACE_CONTEXT_MENU, MARKETPLACE_CONTEXT_ITEMS } from './marketplace-menu';
import { MarketplaceStore } from './marketplace.store';

/**
 * One board's listings — route `marketplace/:boardKey` (spec 1.183 §11.1). Tapping a card opens the detail page;
 * the «…» on a card offers the caller's actions. Board admins also get the closed listings and the review queue.
 */
@Component({
  selector: 'okr-marketplace-list',
  standalone: true,
  imports: [
    SvgIconPipe, TranslatePipe, AsyncPipe,
    Spinner, EmptyList, ListFilter, Menu, ListingCard,
    IonHeader, IonToolbar, IonButtons, IonButton, IonTitle, IonMenuButton, IonIcon, IonPopover, IonContent,
    IonSegment, IonSegmentButton, IonLabel, IonChip, IonBadge, IonNote, IonGrid, IonRow, IonCol,
  ],
  providers: [MarketplaceStore],
  styles: [`
    .chips { display: flex; gap: 4px; overflow-x: auto; padding: 4px 8px; scrollbar-width: none; }
    .chips ion-chip { flex: 0 0 auto; }
    .description { display: block; padding: 8px 16px 0; white-space: pre-line; }
    .item { position: relative; }
    .item okr-listing-card { display: block; }
    .item .more { position: absolute; top: 4px; right: 4px; --padding-start: 4px; --padding-end: 4px; }
    .list { display: flex; flex-direction: column; gap: 8px; padding: 8px; max-width: 900px; margin: 0 auto; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ filteredCount() }}/{{ count() }} {{ boardName() }}</ion-title>
        @if (menuItemsStore.canOpen(contextMenuName)) {
          <ion-buttons slot="end">
            <ion-button id="{{ popupId }}">
              <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
            </ion-button>
            <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true" (ionPopoverDidDismiss)="onPopoverDismiss($event)">
              <ng-template>
                <ion-content>
                  <okr-menu [menuName]="contextMenuName" [excludeNames]="excludedMenuItems()" />
                </ion-content>
              </ng-template>
            </ion-popover>
          </ion-buttons>
        }
      </ion-toolbar>
      @if (store.hasBothDirections() && !store.showReview()) {
        <ion-toolbar>
          <ion-segment [value]="store.direction()" (ionChange)="onDirectionChange($event.detail.value)">
            <ion-segment-button value="offer"><ion-label>{{ i18n().page_direction_offer }}</ion-label></ion-segment-button>
            <ion-segment-button value="request"><ion-label>{{ i18n().page_direction_request }}</ion-label></ion-segment-button>
          </ion-segment>
        </ion-toolbar>
      }
      <okr-list-filter
        (searchTermChanged)="store.setSearchTerm($event)"
        [strings]="offerKindValues()" [stringLabels]="offerKindLabels()" stringsName="offerKind" [stringsLabel]="i18n().page_offer_kind"
        [selectedString]="selectedOfferKind()" (stringsChanged)="store.setOfferKind($event)"
        [initialView]="'list'" (viewToggleChanged)="isListView.set($event)"
      />
      <div class="chips">
        @if (store.categories().length > 0) {
          <ion-chip [outline]="store.categoryKey() !== ''" color="primary" (click)="store.setCategoryKey('')">
            <ion-label>{{ i18n().filter_all }}</ion-label>
          </ion-chip>
          @for (item of store.categories(); track item.name) {
            <ion-chip [outline]="store.categoryKey() !== item.name" color="primary" (click)="store.setCategoryKey(item.name)">
              <ion-label>{{ categoryLabel(item.name) | translate | async }} {{ store.categoryCounts()[item.name] ?? 0 }}</ion-label>
            </ion-chip>
          }
        }
        <ion-chip [outline]="!store.onlyFree()" color="primary" (click)="store.toggleOnlyFree()">
          <ion-label>{{ i18n().filter_free }}</ion-label>
        </ion-chip>
        @if (store.isBoardAdmin()) {
          <ion-chip [outline]="!store.showClosed()" color="medium" (click)="store.toggleShowClosed()">
            <ion-label>{{ i18n().show_closed }}</ion-label>
          </ion-chip>
          <ion-chip [outline]="!store.showReview()" color="warning" (click)="store.toggleShowReview()">
            <ion-label>{{ i18n().page_for_review }}</ion-label>
            @if (store.submitted().length > 0) {
              <ion-badge color="warning">{{ store.submitted().length }}</ion-badge>
            }
          </ion-chip>
        }
      </div>
    </ion-header>

    <ion-content>
      @if (store.board()?.description) {
        <ion-note class="description">{{ store.board()?.description }}</ion-note>
      }
      @if (store.isLoading()) {
        <okr-spinner />
      } @else if (filteredCount() === 0) {
        <okr-empty-list [message]="store.showReview() ? i18n().page_no_review : i18n().empty" />
      } @else if (isListView()) {
        <div class="list">
          @for (listing of store.filteredListings(); track listing.okey) {
            <div class="item">
              <okr-listing-card [listing]="listing" [i18n]="i18n()" [imageUrl]="store.coverUrls()[listing.okey] ?? ''" view="list" (click)="open(listing)" />
              <ion-button class="more" fill="clear" color="medium" (click)="showActions(listing, $event)">
                <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
              </ion-button>
            </div>
          }
        </div>
      } @else {
        <ion-grid>
          <ion-row>
            @for (listing of store.filteredListings(); track listing.okey) {
              <ion-col size="12" size-sm="6" size-lg="4">
                <div class="item">
                  <okr-listing-card [listing]="listing" [i18n]="i18n()" [imageUrl]="store.coverUrls()[listing.okey] ?? ''" view="grid" (click)="open(listing)" />
                  <ion-button class="more" fill="solid" color="light" (click)="showActions(listing, $event)">
                    <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
                  </ion-button>
                </div>
              </ion-col>
            }
          </ion-row>
        </ion-grid>
      }
    </ion-content>
  `,
})
export class MarketplaceList {
  protected readonly store = inject(MarketplaceStore);
  protected readonly menuItemsStore = inject(MenuItemsStore);
  private readonly alertService = inject(AlertService);
  private readonly router = inject(Router);

  // route param (withComponentInputBinding); '' when unbound
  public readonly boardKey = input('');

  protected readonly i18n = this.store.i18n;
  protected readonly contextMenuName = MARKETPLACE_CONTEXT_MENU;
  protected readonly popupId = contextMenuId('c_marketplace_list');
  protected readonly isListView = signal(true);

  protected readonly count = computed(() => this.store.shownListings().length);
  protected readonly filteredCount = computed(() => this.store.filteredListings().length);
  protected readonly boardName = computed(() => this.store.board()?.name ?? this.i18n().page_listings);

  /** offer kinds are a filter only for offers on a board with more than one kind */
  protected readonly offerKindValues = computed(() => {
    const kinds = this.store.board()?.offerKinds ?? [];
    if (kinds.length < 2 || (this.store.hasBothDirections() && this.store.direction() !== 'offer')) return [];
    return ['all', ...kinds];
  });
  protected readonly offerKindLabels = computed(() => {
    const i18n = this.i18n();
    const labels: Record<string, string> = {
      all: i18n.filter_all,
      sell: i18n.offer_kind_sell,
      lend: i18n.offer_kind_lend,
      rent: i18n.offer_kind_rent,
      giveAway: i18n.offer_kind_give_away,
    };
    return this.offerKindValues().map((value) => labels[value] ?? value);
  });
  protected readonly selectedOfferKind = computed(() => this.store.offerKind() || 'all');

  /** the context menu is one DB menu; what the caller may not do is left out here (the board admin check is not a role) */
  protected readonly excludedMenuItems = computed(() => {
    const excluded: string[] = [];
    if (!this.store.canPost()) excluded.push(MARKETPLACE_CONTEXT_ITEMS.addListing);
    if (!this.store.isBoardAdmin()) excluded.push(MARKETPLACE_CONTEXT_ITEMS.editBoard, MARKETPLACE_CONTEXT_ITEMS.reviewQueue);
    return excluded;
  });

  constructor() {
    effect(() => this.store.setBoardKey(this.boardKey() ?? ''));
  }

  protected categoryLabel(itemName: string): string {
    return getItemLabel(this.store.categoryList(), itemName);
  }

  protected onDirectionChange(value: unknown): void {
    if (value === 'offer' || value === 'request') this.store.setDirection(value as ListingDirection);
  }

  protected async open(listing: ListingModel): Promise<void> {
    await navigateByUrl(this.router, getListingPath(listing.boardKey, listing.okey));
  }

  protected async showActions(listing: ListingModel, event: Event): Promise<void> {
    event.stopPropagation();
    await this.store.showActions(listing);
  }

  private async editBoard(): Promise<void> {
    const board = this.store.board();
    if (board) await this.store.editBoard(board);
  }

  protected async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return; // dismissed without choosing an item (backdrop/escape) — not an error
    switch (selectedMethod) {
      case 'addListing': await this.store.addListing(); break;
      case 'myListings': await navigateByUrl(this.router, '/private/marketplace/mine'); break;
      case 'editBoard': await this.editBoard(); break;
      case 'reviewQueue': this.store.toggleShowReview(); break;
      case 'editSubscription': await this.store.editSubscription(); break;
      default: this.alertService.error(`MarketplaceList.onPopoverDismiss: unknown method ${selectedMethod}`);
    }
  }
}
