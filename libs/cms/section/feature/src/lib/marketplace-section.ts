import { Component, computed, inject, input } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { IonButton, IonCard, IonCardContent, IonCol, IonGrid, IonIcon, IonRow } from '@ionic/angular';
import { catchError, combineLatest, map, Observable, of } from 'rxjs';

import { DocumentService } from '@okr/content-document-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { ListingModel, MarketplaceBoardModel, MarketplaceConfig, SectionModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, OptionalCardHeader, Spinner } from '@okr/shared-ui';
import { navigateByUrl, resourceParams } from '@okr/shared-util-angular';
import { SECTION_I18N_KEYS, SectionI18n } from '@okr/cms-section-util';
import { ListingService, MarketplaceBoardService } from '@okr/social-marketplace-data-access';
import { ListingActions } from '@okr/social-marketplace-feature';
import { ListingCard } from '@okr/social-marketplace-ui';
import { getListingPath } from '@okr/social-marketplace-util';

const CARD_IMAGE_SIZE = 320;

/**
 * Marktplatz (spec 1.183 §11.7): the open listings of one board as cards — newest first, optionally of one
 * category — and «Neues Inserat» for those who may post. A card opens the listing page; the new listing goes
 * through the shared `ListingActions` flow (edit modal, image upload).
 *
 * Loaded only through `@defer` in the dispatcher, so the marketplace libs stay out of an app's first paint.
 */
@Component({
  selector: 'okr-marketplace-section',
  standalone: true,
  imports: [OptionalCardHeader, Spinner, EmptyList, ListingCard, SvgIconPipe, IonCard, IonCardContent, IonButton, IonIcon, IonGrid, IonRow, IonCol],
  styles: [`
    ion-card { padding: 0px; margin: 0px; border: 0px; box-shadow: none !important; }
    .list { display: flex; flex-direction: column; gap: 8px; }
    okr-listing-card { display: block; cursor: pointer; }
    .actions { display: flex; justify-content: flex-end; padding-top: 8px; }
  `],
  template: `
    @if (isLoading()) {
      <okr-spinner />
    } @else {
      <ion-card>
        <okr-optional-card-header [intro]="section()?.intro" [introPosition]="section()?.introPosition" [title]="title()" [subTitle]="subTitle()" />
        <ion-card-content>
          @if (!config().boardKey) {
            <okr-empty-list [message]="i18n.marketplace_noBoard()" />
          } @else if (!board()) {
            <okr-empty-list [message]="i18n.marketplace_boardGone()" />
          } @else if (listings().length === 0) {
            <okr-empty-list [message]="marketplaceI18n().empty" />
          } @else if (config().view === 'grid') {
            <ion-grid>
              <ion-row>
                @for (listing of listings(); track listing.okey) {
                  <ion-col size="12" size-sm="6" size-lg="4">
                    <okr-listing-card [listing]="listing" [i18n]="marketplaceI18n()" [imageUrl]="coverUrls()[listing.okey] ?? ''" view="grid" (click)="open(listing)" />
                  </ion-col>
                }
              </ion-row>
            </ion-grid>
          } @else {
            <div class="list">
              @for (listing of listings(); track listing.okey) {
                <okr-listing-card [listing]="listing" [i18n]="marketplaceI18n()" [imageUrl]="coverUrls()[listing.okey] ?? ''" view="list" (click)="open(listing)" />
              }
            </div>
          }
          @if (canAdd()) {
            <div class="actions">
              <ion-button fill="outline" (click)="add()">
                <ion-icon slot="start" src="{{ 'add' | svgIcon }}" />
                {{ marketplaceI18n().new_listing }}
              </ion-button>
            </div>
          }
        </ion-card-content>
      </ion-card>
    }
  `,
})
export class MarketplaceSectionComponent {
  private readonly appStore = inject(AppStore);
  private readonly listingService = inject(ListingService);
  private readonly boardService = inject(MarketplaceBoardService);
  private readonly documentService = inject(DocumentService);
  private readonly actions = inject(ListingActions);
  private readonly router = inject(Router);
  protected readonly i18n = inject(I18nService).translateAll(SECTION_I18N_KEYS) as SectionI18n;
  protected readonly marketplaceI18n = this.actions.i18n;

  public section = input<SectionModel>();
  public editMode = input<boolean>(false);

  protected readonly title = computed(() => this.section()?.title);
  protected readonly subTitle = computed(() => this.section()?.subTitle);
  protected readonly config = computed<MarketplaceConfig>(() => {
    const c = this.section()?.properties as Partial<MarketplaceConfig> | undefined;
    return {
      boardKey: c?.boardKey ?? '',
      categoryKey: c?.categoryKey ?? '',
      maxItems: c?.maxItems ?? 6,
      view: c?.view ?? 'grid',
      showNewButton: c?.showNewButton ?? true,
    };
  });

  private readonly boardResource = rxResource({
    params: resourceParams(() => this.config().boardKey),
    stream: ({ params }) => this.boardService.read(params).pipe(catchError(() => of(undefined as MarketplaceBoardModel | undefined))),
  });
  protected readonly board = computed(() => this.boardResource.value());

  private readonly listingsResource = rxResource({
    params: resourceParams(() => ({ tenantId: this.appStore.tenantId(), boardKey: this.config().boardKey })),
    stream: ({ params }) => params.boardKey
      ? this.listingService.listOpen(params.tenantId, params.boardKey, false).pipe(catchError(() => of([] as ListingModel[])))
      : of([] as ListingModel[]),
  });
  protected readonly listings = computed(() => {
    const { categoryKey, maxItems } = this.config();
    const all = this.listingsResource.value() ?? [];
    return (categoryKey ? all.filter((l) => l.categoryKey === categoryKey) : all).slice(0, Math.max(1, maxItems));
  });
  protected readonly isLoading = computed(() => this.boardResource.isLoading() || this.listingsResource.isLoading());

  /** imgix thumbnail of each shown listing's first picture, keyed by listing okey */
  private readonly coverResource = rxResource({
    params: resourceParams(() => this.listings().filter((l) => l.imageKeys?.length).map((l) => [l.okey, l.imageKeys[0]] as [string, string])),
    stream: ({ params }): Observable<Record<string, string>> => {
      if (params.length === 0) return of({});
      return combineLatest(params.map(([, docKey]) => this.documentService.read(docKey))).pipe(
        map((docs) => Object.fromEntries(params.map(([listingKey], i) => [listingKey, this.actions.imageUrl(docs[i]?.fullPath, CARD_IMAGE_SIZE)]))),
        catchError(() => of({} as Record<string, string>)),
      );
    },
  });
  protected readonly coverUrls = computed(() => this.coverResource.value() ?? {});

  protected readonly canAdd = computed(() => this.config().showNewButton && !this.editMode() && this.actions.canPost(this.board()));

  protected async open(listing: ListingModel): Promise<void> {
    if (this.editMode()) return;
    await navigateByUrl(this.router, getListingPath(listing.boardKey, listing.okey));
  }

  protected async add(): Promise<void> {
    const board = this.board();
    if (board) await this.actions.add(board);
  }
}
