import { Component, computed, input } from '@angular/core';
import { IonBadge, IonIcon, IonNote } from '@ionic/angular';

import { ListingModel } from '@okr/shared-models';
import { ImgDirective } from '@okr/shared-ui';
import { SvgIconPipe } from '@okr/shared-pipes';
import { getAvailabilityLabel, getPriceLabel, MarketplaceI18n } from '@okr/social-marketplace-util';

const DESCRIPTION_PREVIEW = 80;

/** One listing in the board list or grid (spec 1.183 §11.1). Presentational: clicks bubble to the list's host. */
@Component({
  selector: 'okr-listing-card',
  standalone: true,
  imports: [IonBadge, IonIcon, IonNote, SvgIconPipe, ImgDirective],
  styles: [`
    :host { display: block; }
    .card { display: flex; gap: 12px; padding: 12px; border: 1px solid var(--ion-color-light-shade); border-radius: 12px; background: var(--ion-item-background, var(--ion-background-color)); color: var(--ion-text-color); cursor: pointer; }
    .card.grid { flex-direction: column; padding: 0 0 12px; overflow: hidden; }
    .photo { position: relative; flex: 0 0 96px; height: 96px; border-radius: 8px; overflow: hidden; background: var(--ion-color-light); }
    .grid .photo { flex: none; width: 100%; height: 160px; border-radius: 0; }
    .photo img { width: 100%; height: 100%; object-fit: cover; }
    .body { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1; }
    .grid .body { padding: 0 12px; }
    .title { margin: 0; font-size: 16px; font-weight: 600; }
    .description { margin: 0; font-size: 14px; color: var(--ion-color-medium); }
    .price { font-weight: 600; color: var(--ion-color-primary); }
    .meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .comments { display: inline-flex; align-items: center; gap: 4px; margin-left: auto; }
  `],
  template: `
    <div class="card" [class.grid]="view() === 'grid'">
      <div class="photo">
        @if (imageUrl()) {
          <img okrImg [src]="imageUrl()" [alt]="listing().title" />
        }
      </div>
      <div class="body">
        <div class="meta">
          <h3 class="title">{{ listing().title }}</h3>
          @if (listing().direction === 'request') {
            <ion-badge color="tertiary">{{ i18n().direction_request_one }}</ion-badge>
          }
          @if (listing().state === 'reserved') {
            <ion-badge color="warning">{{ i18n().state_reserved }}</ion-badge>
          }
        </div>
        @if (preview()) {
          <p class="description">{{ preview() }}</p>
        }
        <span class="price">{{ priceLabel() }}</span>
        <div class="meta">
          <ion-note>{{ placeLine() }}</ion-note>
          @if ((listing().commentCount ?? 0) > 0) {
            <span class="comments">
              <ion-icon src="{{ 'chatbubble' | svgIcon }}" />
              <ion-note>{{ listing().commentCount }}</ion-note>
            </span>
          }
        </div>
      </div>
    </div>
  `,
})
export class ListingCard {
  public readonly listing = input.required<ListingModel>();
  public readonly i18n = input.required<MarketplaceI18n>();
  public readonly imageUrl = input('');
  public readonly view = input<'list' | 'grid'>('list');

  protected readonly preview = computed(() => {
    const text = (this.listing().description ?? '').trim();
    return text.length > DESCRIPTION_PREVIEW ? text.slice(0, DESCRIPTION_PREVIEW).trimEnd() + '…' : text;
  });
  protected readonly priceLabel = computed(() => getPriceLabel(this.listing(), this.i18n()));
  protected readonly placeLine = computed(() => {
    const parts = [this.listing().locationText, getAvailabilityLabel(this.listing(), this.i18n())].filter((p) => !!p);
    return parts.join(' · ');
  });
}
