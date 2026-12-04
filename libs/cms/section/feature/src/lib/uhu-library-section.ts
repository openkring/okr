import { Component, computed, inject, input } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { IonCard, IonCardContent, IonCol, IonGrid, IonNote, IonRow } from '@ionic/angular';
import { catchError, combineLatest, map, of } from 'rxjs';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { SectionModel, UHU_LIBRARY_CONFIG_SHAPE, UhuLibraryConfig, UhuLibraryEntryModel } from '@okr/shared-models';
import { EmptyList, OptionalCardHeader, Spinner } from '@okr/shared-ui';
import { navigateByUrl, resourceParams, VersionCheckService } from '@okr/shared-util-angular';
import { getItemLabel } from '@okr/shared-util-core';
import { SECTION_I18N_KEYS, SectionI18n } from '@okr/cms-section-util';
import { UhuLibraryService } from '@okr/social-uhu-data-access';
import { UhuLibraryCard } from '@okr/social-uhu-ui';
import {
  entryAverage, getUhuLibraryEntryPath, isEntryStale, isUhuEnabled, selectSectionEntries, UHU_I18N_KEYS, UHU_TOPICS_CATEGORY, UhuI18n,
} from '@okr/social-uhu-util';

/**
 * Hilfe-Bibliothek (spec 1.188 §14.8): published UHU library entries of the configured topics as cards, newest or
 * best rated first, at most `max`. A card opens the entry page.
 *
 * Quiet where UHU is not available: without the feature in the app tenant, or without a signed-in person, nothing
 * is read and nothing is shown (the editor gets a note). A failed read (e.g. denied by the rules) is an empty list,
 * never an error. Loaded only through `@defer` in the dispatcher, so the UHU libs stay out of an app's first paint.
 */
@Component({
  selector: 'okr-uhu-library-section',
  standalone: true,
  imports: [OptionalCardHeader, Spinner, EmptyList, UhuLibraryCard, IonCard, IonCardContent, IonGrid, IonRow, IonCol, IonNote],
  styles: [`
    ion-card { padding: 0px; margin: 0px; border: 0px; box-shadow: none !important; }
    okr-uhu-library-card { display: block; cursor: pointer; }
  `],
  template: `
    @if (isAvailable()) {
      @if (isLoading()) {
        <okr-spinner />
      } @else {
        <ion-card>
          <okr-optional-card-header [intro]="section()?.intro" [introPosition]="section()?.introPosition" [title]="section()?.title" [subTitle]="section()?.subTitle" />
          <ion-card-content>
            @if (entries().length === 0) {
              <okr-empty-list [message]="uhuI18n.entry_empty()" />
            } @else {
              <ion-grid>
                <ion-row>
                  @for (entry of entries(); track entry.okey) {
                    <ion-col size="12" size-md="6" size-lg="4">
                      <okr-uhu-library-card
                        [entry]="entry" [i18n]="uhuI18n" [topicLabels]="topicLabels()"
                        [isStale]="isStale(entry)" [average]="average(entry)"
                        (click)="open(entry)" />
                    </ion-col>
                  }
                </ion-row>
              </ion-grid>
            }
          </ion-card-content>
        </ion-card>
      }
    } @else if (editMode()) {
      <ion-note>{{ i18n.uhuLibrary_off() }}</ion-note>
    }
  `,
})
export class UhuLibrarySectionComponent {
  private readonly appStore = inject(AppStore);
  private readonly libraryService = inject(UhuLibraryService);
  private readonly versionCheck = inject(VersionCheckService);
  private readonly i18nService = inject(I18nService);
  private readonly router = inject(Router);
  protected readonly i18n = this.i18nService.translateAll(SECTION_I18N_KEYS) as SectionI18n;
  protected readonly uhuI18n = this.i18nService.translateAll(UHU_I18N_KEYS) as UhuI18n;

  public section = input<SectionModel>();
  public editMode = input<boolean>(false);

  /** older sections lack fields: fall back to the shape's defaults (max is clamped by selectSectionEntries) */
  protected readonly config = computed<UhuLibraryConfig>(() => {
    const c = this.section()?.properties as Partial<UhuLibraryConfig> | undefined;
    return {
      topicKeys: Array.isArray(c?.topicKeys) ? c.topicKeys : [],
      sort: c?.sort === 'best' ? 'best' : UHU_LIBRARY_CONFIG_SHAPE.sort,
      max: c?.max ?? UHU_LIBRARY_CONFIG_SHAPE.max,
    };
  });

  /** the same gate as the UHU library list: the feature is on in the app tenant and a person is signed in */
  protected readonly isAvailable = computed(() =>
    isUhuEnabled(this.appStore.appConfig().enabledFeatures) && !!this.appStore.currentUser()?.personKey);

  private readonly entriesResource = rxResource({
    params: resourceParams(() => ({ on: this.isAvailable() })),
    stream: ({ params }) => params.on
      ? this.libraryService.listPublished().pipe(catchError(() => of([] as UhuLibraryEntryModel[])))
      : of([] as UhuLibraryEntryModel[]),
  });
  protected readonly isLoading = computed(() => this.entriesResource.isLoading() && this.entriesResource.value() === undefined);
  protected readonly entries = computed(() => {
    // Firestore reads skip the model defaults: coalesce what sorting and the card rely on
    const all = (this.entriesResource.value() ?? []).map((e) => ({
      ...e, topicKeys: e.topicKeys ?? [], title: e.title ?? '', summary: e.summary ?? '', publishedAt: e.publishedAt ?? '',
      thanksCount: e.thanksCount ?? 0, ratingCount: e.ratingCount ?? 0, ratingSum: e.ratingSum ?? 0,
    }));
    return selectSectionEntries(all, this.config());
  });

  private readonly topicCategory = computed(() => this.appStore.tryGetCategory(UHU_TOPICS_CATEGORY));
  /** topic key -> label; the labels of `uhu-topics` are translation keys, an unresolved one shows the key */
  private readonly topicLabelsResource = rxResource({
    params: () => ({ keys: (this.topicCategory()?.items ?? []).map((i) => i.name) }),
    stream: ({ params }) => params.keys.length === 0
      ? of({} as Record<string, string>)
      : combineLatest(params.keys.map((k) => this.i18nService.translate(getItemLabel(this.topicCategory(), k)))).pipe(
          map((labels) => Object.fromEntries(params.keys.map((k, i) => [k, labels[i] || k]))),
        ),
  });
  protected readonly topicLabels = computed(() => this.topicLabelsResource.value() ?? {});

  protected isStale(entry: UhuLibraryEntryModel): boolean {
    return isEntryStale(entry.kringVersion, this.versionCheck.getCurrentVersion());
  }

  protected average(entry: UhuLibraryEntryModel): number | undefined {
    return entryAverage(entry);
  }

  protected async open(entry: UhuLibraryEntryModel): Promise<void> {
    if (this.editMode()) return;
    await navigateByUrl(this.router, getUhuLibraryEntryPath(entry.okey));
  }
}
