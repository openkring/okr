import { AsyncPipe } from '@angular/common';
import { Component, computed, effect, inject, input } from '@angular/core';
import {
  IonAccordionGroup, IonBackButton, IonBadge, IonButton, IonButtons, IonCard, IonCardContent, IonContent, IonHeader, IonIcon, IonItem,
  IonLabel, IonList, IonNote, IonTitle, IonToolbar,
} from '@ionic/angular';

import { AvatarDisplay } from '@okr/avatar-ui';
import { ArticleCarousel } from '@okr/cms-article-feature';
import { CommentsAccordion, ContentReportService } from '@okr/comment-feature';
import { TranslatePipe } from '@okr/shared-i18n';
import { IMAGE_STYLE_SHAPE, ImageStyle, ListingModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, Spinner } from '@okr/shared-ui';
import { getItemLabel } from '@okr/shared-util-core';
import { getAvailabilityLabel, getPriceLabel, MarketplaceI18n } from '@okr/social-marketplace-util';

import { ListingStore } from './listing.store';

/**
 * One listing — route `marketplace/:boardKey/:listingKey` (spec 1.183 §11.2): the images, the fields, the board's
 * property fields, the links, who offers it, the contact area (§8.2) and the questions (comments, §8.1).
 */
@Component({
  selector: 'okr-listing-page',
  standalone: true,
  imports: [
    SvgIconPipe, TranslatePipe, AsyncPipe, Spinner, AvatarDisplay, EmptyList, ArticleCarousel, CommentsAccordion,
    IonHeader, IonToolbar, IonButtons, IonBackButton, IonButton, IonTitle, IonIcon, IonContent, IonCard, IonCardContent,
    IonList, IonItem, IonLabel, IonNote, IonBadge, IonAccordionGroup,
  ],
  providers: [ListingStore],
  styles: [`
    .page { max-width: 900px; margin: 0 auto; }
    .banner { margin: 8px 16px; padding: 12px 16px; border-radius: 12px; background: var(--ion-color-light); color: var(--ion-color-medium-shade); }
    .chips { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    h1 { margin: 8px 0 4px; font-size: 22px; font-weight: 700; }
    .price { font-size: 18px; font-weight: 600; color: var(--ion-color-primary); }
    .description { white-space: pre-line; margin-top: 12px; color: var(--ion-text-color); }
    .contact { display: flex; gap: 8px; padding: 0 16px 16px; }
    .contact ion-button { flex: 1; }
    a { word-break: break-all; }
    .author { display: flex; align-items: center; gap: 4px; margin-top: 8px; }
    .author okr-avatar-display { cursor: pointer; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-back-button [defaultHref]="backHref()" /></ion-buttons>
        <ion-title>{{ store.board()?.name ?? i18n().page_as_title }}</ion-title>
        @if (store.hasActions()) {
          <ion-buttons slot="end">
            <ion-button (click)="store.showActions()">
              <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
            </ion-button>
          </ion-buttons>
        }
      </ion-toolbar>
    </ion-header>
    <ion-content>
      @if (store.isLoading()) {
        <okr-spinner />
      } @else {
        @if (store.listing(); as listing) {
          <div class="page">
            @if (store.isClosed()) {
              <div class="banner">{{ i18n().closed_banner }}</div>
            }
            @if (store.images().length > 0) {
              <okr-article-carousel [images]="store.images()" [imageStyle]="imageStyle" [emitImageClicks]="true" (imageSelected)="store.showImage($event)" />
            }
            <ion-card>
              <ion-card-content>
                <div class="chips">
                  <ion-badge color="medium">{{ kindLabel(listing) }}</ion-badge>
                  @if (listing.categoryKey) {
                    <ion-badge color="light">{{ categoryLabel(listing.categoryKey) | translate | async }}</ion-badge>
                  }
                  @if (listing.state !== 'open') {
                    <ion-badge color="warning">{{ stateLabel(listing) }}</ion-badge>
                  }
                </div>
                <h1>{{ listing.title }}</h1>
                <div class="price">{{ priceLabel(listing) }}</div>
                @if (showAuthor() && store.author(); as author) {
                  <div class="author">
                    <ion-note>{{ listing.direction === 'request' ? i18n().searched_by : i18n().offered_by }}</ion-note>
                    <okr-avatar-display [avatars]="[author]" [showName]="true" (click)="store.showAuthor()" />
                  </div>
                }
                @if (listing.description) {
                  <div class="description">{{ listing.description }}</div>
                }
              </ion-card-content>
            </ion-card>

            <ion-list lines="inset">
              @if (listing.locationText) {
                <ion-item><ion-label>{{ i18n().location }}</ion-label><ion-note slot="end">{{ listing.locationText }}</ion-note></ion-item>
              }
              <ion-item><ion-label>{{ i18n().available }}</ion-label><ion-note slot="end">{{ availabilityLabel(listing) }}</ion-note></ion-item>
              <ion-item><ion-label>{{ i18n().handover }}</ion-label><ion-note slot="end">{{ handoverLabel(listing) }}</ion-note></ion-item>
              @for (row of store.itemRows(listing); track row.key) {
                <ion-item><ion-label>{{ row.key }}</ion-label><ion-note slot="end">{{ row.value }}</ion-note></ion-item>
              }
            </ion-list>

            @if (linksOf(listing).length > 0) {
              <ion-list lines="inset">
                <ion-item lines="none"><ion-label><strong>{{ i18n().page_links }}</strong></ion-label></ion-item>
                @for (link of linksOf(listing); track $index) {
                  <ion-item>
                    <ion-icon slot="start" src="{{ 'link' | svgIcon }}" />
                    <ion-label><a [href]="link" target="_blank" rel="noopener noreferrer">{{ link }}</a></ion-label>
                  </ion-item>
                }
              </ion-list>
            }

            @if (store.canContact()) {
              <div class="contact">
                <ion-button color="primary" (click)="store.contactByDm()">
                  <ion-icon slot="start" src="{{ 'chatbubble' | svgIcon }}" />
                  {{ i18n().message }}
                </ion-button>
                @if (store.canEmail()) {
                  <ion-button color="primary" fill="outline" (click)="store.contactByEmail()">
                    <ion-icon slot="start" src="{{ 'email' | svgIcon }}" />
                    {{ i18n().email }}
                  </ion-button>
                }
              </div>
            }

            @if (store.currentUser(); as user) {
              @if (listing.authorKey !== user.personKey) {
                <div class="report">
                  <ion-button fill="clear" color="medium" size="small" (click)="report(listing)">
                    <ion-icon slot="start" src="{{ 'alert-circle' | svgIcon }}" />
                    {{ reportService.i18n.action() }}
                  </ion-button>
                </div>
              }
            }

            @if (listing.state !== 'draft' && listing.state !== 'submitted') {
              <ion-accordion-group value="comments">
                <okr-comments-accordion [parentKey]="'listing.' + listing.okey" [readOnly]="store.commentsReadOnly()" />
              </ion-accordion-group>
            }
          </div>
        } @else {
          <okr-empty-list [message]="i18n().page_not_found" />
        }
      }
    </ion-content>
  `,
})
export class ListingPage {
  protected readonly store = inject(ListingStore);
  protected readonly reportService = inject(ContentReportService);

  // route params (withComponentInputBinding); '' when unbound
  public readonly boardKey = input('');
  public readonly listingKey = input('');

  protected readonly i18n = this.store.i18n;
  protected readonly imageStyle: ImageStyle = { ...IMAGE_STYLE_SHAPE };
  protected readonly backHref = computed(() => `/private/marketplace/${this.boardKey() ?? ''}`);
  /** «Angeboten von …» only on members boards (spec 1.183 §11.2) */
  protected readonly showAuthor = computed(() => (this.store.board()?.visibility ?? 'members') === 'members');

  constructor() {
    effect(() => this.store.setKeys(this.boardKey() ?? '', this.listingKey() ?? ''));
  }

  protected async report(listing: ListingModel): Promise<void> {
    await this.reportService.report({ kind: 'listing', text: listing.title, reference: `listing.${listing.okey}` });
  }

  /** legacy documents may lack the field (Firestore reads skip model defaults) */
  protected linksOf(listing: ListingModel): string[] {
    return listing.links ?? [];
  }

  protected priceLabel(listing: ListingModel): string {
    return getPriceLabel(listing, this.i18n());
  }

  protected availabilityLabel(listing: ListingModel): string {
    return getAvailabilityLabel(listing, this.i18n());
  }

  protected categoryLabel(itemName: string): string {
    return getItemLabel(this.store.actions.categoryListOf(this.store.board()), itemName);
  }

  protected kindLabel(listing: ListingModel): string {
    const i18n: MarketplaceI18n = this.i18n();
    if (listing.direction === 'request') return i18n.direction_request_one;
    const labels: Record<string, string> = {
      sell: i18n.offer_kind_sell,
      lend: i18n.offer_kind_lend,
      rent: i18n.offer_kind_rent,
      giveAway: i18n.offer_kind_give_away,
    };
    return labels[listing.offerKind] ?? listing.offerKind;
  }

  protected stateLabel(listing: ListingModel): string {
    const i18n = this.i18n();
    const labels: Record<string, string> = {
      draft: i18n.state_draft,
      submitted: i18n.state_submitted,
      open: i18n.state_open,
      reserved: i18n.state_reserved,
      closed: i18n.state_closed,
    };
    return labels[listing.state] ?? listing.state;
  }

  protected handoverLabel(listing: ListingModel): string {
    const i18n = this.i18n();
    const labels: Record<string, string> = {
      pickup: i18n.handover_pickup,
      selfDismantle: i18n.handover_self_dismantle,
      delivery: i18n.handover_delivery,
      shipping: i18n.handover_shipping,
    };
    return labels[listing.handover] ?? listing.handover;
  }
}
