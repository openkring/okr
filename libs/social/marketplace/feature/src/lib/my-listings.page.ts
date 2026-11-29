import { Component, computed, inject } from '@angular/core';
import { Router } from '@angular/router';
import {
  IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonItem, IonItemDivider, IonItemGroup, IonLabel, IonList, IonMenuButton,
  IonThumbnail, IonTitle, IonToolbar,
} from '@ionic/angular';

import { InquiryModel, ListingModel, ListingState } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ImgDirective, Spinner } from '@okr/shared-ui';
import { navigateByUrl } from '@okr/shared-util-angular';
import { convertDateFormatToString, DateFormat } from '@okr/shared-util-core';
import { getListingPath, getSenderName, groupListingsByState } from '@okr/social-marketplace-util';

import { MarketplaceStore } from './marketplace.store';

/**
 * «Meine Inserate» — route `marketplace/mine` (spec 1.183 §11.4): the caller's listings across all boards of the
 * tenant, grouped by state, with the same ActionSheet as the board list and the inquiries received per listing.
 */
@Component({
  selector: 'okr-my-listings-page',
  standalone: true,
  imports: [
    SvgIconPipe, Spinner, EmptyList, ImgDirective,
    IonHeader, IonToolbar, IonButtons, IonButton, IonMenuButton, IonTitle, IonIcon, IonContent, IonList, IonItemGroup, IonItemDivider,
    IonItem, IonLabel, IonThumbnail,
  ],
  providers: [MarketplaceStore],
  styles: [`
    ion-thumbnail { --border-radius: 8px; background: var(--ion-color-light); }
    ion-thumbnail img { width: 100%; height: 100%; object-fit: cover; border-radius: 8px; }
    .inquiry { --padding-start: 32px; font-size: 14px; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ store.myListings().length }} {{ i18n().my_listings }}</ion-title>
      </ion-toolbar>
    </ion-header>
    <ion-content>
      @if (store.myListingsResource.isLoading()) {
        <okr-spinner />
      } @else if (groups().length === 0) {
        <okr-empty-list [message]="i18n().empty" />
      } @else {
        <ion-list>
          @for (group of groups(); track group.state) {
            <ion-item-group>
              <ion-item-divider color="light"><ion-label>{{ stateLabel(group.state) }}</ion-label></ion-item-divider>
              @for (listing of group.listings; track listing.okey) {
                <ion-item button [detail]="false" (click)="store.showActions(listing)">
                  <ion-thumbnail slot="start">
                    @if (store.coverUrls()[listing.okey]; as url) {
                      <img okrImg [src]="url" [alt]="listing.title" />
                    }
                  </ion-thumbnail>
                  <ion-label>
                    <h2>{{ listing.title }}</h2>
                    <p>{{ subtitle(listing) }}</p>
                  </ion-label>
                  @if (listing.state !== 'draft' && listing.state !== 'submitted') {
                    <ion-button slot="end" fill="clear" (click)="open(listing, $event)">
                      <ion-icon slot="icon-only" src="{{ 'eye-on' | svgIcon }}" />
                    </ion-button>
                  }
                </ion-item>
                @for (inquiry of inquiriesOf(listing); track inquiry.okey) {
                  <ion-item class="inquiry" lines="none">
                    <ion-icon slot="start" src="{{ (inquiry.channel === 'dm' ? 'chatbubble' : 'email') | svgIcon }}" />
                    <ion-label class="ion-text-wrap">
                      <p>{{ senderName(inquiry) }} · {{ channelLabel(inquiry) }} · {{ viewDate(inquiry.createdAt) }}</p>
                      @if (inquiry.message) {
                        <p>{{ inquiry.message }}</p>
                      }
                    </ion-label>
                  </ion-item>
                }
              }
            </ion-item-group>
          }
        </ion-list>
      }
    </ion-content>
  `,
})
export class MyListingsPage {
  protected readonly store = inject(MarketplaceStore);
  private readonly router = inject(Router);

  protected readonly i18n = this.store.i18n;
  protected readonly groups = computed(() => groupListingsByState(this.store.myListings()));

  constructor() {
    this.store.setLoadMine(true);
  }

  protected inquiriesOf(listing: ListingModel): InquiryModel[] {
    return this.store.inquiriesByListing()[listing.okey] ?? [];
  }

  /** «Skiff-Börse · 2 Anfragen»; a draft «nur für dich sichtbar» */
  protected subtitle(listing: ListingModel): string {
    const i18n = this.i18n();
    const parts = [this.store.boardOf(listing)?.name ?? ''];
    if (listing.state === 'draft') parts.push(i18n.page_only_you);
    const inquiries = this.inquiriesOf(listing).length;
    if (inquiries > 0) parts.push(`${inquiries} ${i18n.page_inquiries}`);
    if ((listing.commentCount ?? 0) > 0) parts.push(`${listing.commentCount} ${i18n.questions}`);
    return parts.filter((p) => !!p).join(' · ');
  }

  protected stateLabel(state: ListingState): string {
    const i18n = this.i18n();
    const labels: Record<string, string> = {
      draft: i18n.state_draft,
      submitted: i18n.state_submitted,
      open: i18n.state_open,
      reserved: i18n.state_reserved,
      closed: i18n.state_closed,
    };
    return labels[state] ?? state;
  }

  /** From the AppStore persons by senderKey — never the client-written inquiry.senderName. */
  protected senderName(inquiry: InquiryModel): string {
    return getSenderName(this.store.appStore.getPerson(inquiry.senderKey), this.i18n().page_deleted_member);
  }

  protected channelLabel(inquiry: InquiryModel): string {
    return inquiry.channel === 'dm' ? this.i18n().page_inquiry_by_dm : this.i18n().page_inquiry_by_email;
  }

  protected viewDate(storeDateTime: string): string {
    return storeDateTime ? convertDateFormatToString(storeDateTime, DateFormat.StoreDateTime, DateFormat.ViewDateTime) : '';
  }

  protected async open(listing: ListingModel, event: Event): Promise<void> {
    event.stopPropagation();
    await navigateByUrl(this.router, getListingPath(listing.boardKey, listing.okey));
  }
}
