import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { of, switchMap } from 'rxjs';
import { map } from 'rxjs/operators';
import { ModalController } from '@ionic/angular';

import { SectionService } from '@okr/cms-section-data-access';
import { AppStore } from '@okr/shared-feature';
import { ArticleSection, PageCollection, PageModel, SectionModel } from '@okr/shared-models';
import { I18nService } from '@okr/shared-i18n';
import { belongsToTenant, replaceSubstring } from '@okr/shared-util-core';
import { filterNewsByTag, SECTION_I18N_KEYS } from '@okr/cms-section-util';

export type NewsState = {
  blogPageKey: string | undefined;
  maxItems: number | undefined; // max items to show, undefined means all
  tag: string | undefined; // only news with this tag (spec 1.165 NW2), undefined/'' = all
};

const initialNewsState: NewsState = {
  blogPageKey: undefined,
  maxItems: undefined,
  tag: undefined,
};

export const NewsStore = signalStore(
  withState(initialNewsState),
  withProps(() => ({
    appStore: inject(AppStore),
    sectionService: inject(SectionService),
    modalController: inject(ModalController),
    i18n: inject(I18nService).translateAll(SECTION_I18N_KEYS)
  })),
  withProps((store) => ({
    newsResource: rxResource({
      params: () => ({
        blogPageKey: store.blogPageKey(),
        maxItems: store.maxItems(),
        tag: store.tag(),
        tenantId: store.appStore.env.tenantId,
      }),
      stream: ({ params }) => {
        const { blogPageKey, maxItems, tag, tenantId } = params;
        if (!blogPageKey) return of([] as ArticleSection[]);

        // 1. Load the blog page to get its ordered sections list. The key may carry the
        //    @TID@ placeholder (`news_@TID@`) — the dashboard's `d-news` section doc is
        //    SHARED across tenants, so an unresolved literal key would hand every tenant
        //    the same (foreign) blog page.
        const pageKey = replaceSubstring(blogPageKey, '@TID@', tenantId);
        return store.appStore.firestoreService.readObject<PageModel>(PageCollection, pageKey).pipe(
          switchMap(page => {
            // A read by document id bypasses the `tenants array-contains` filter, and
            // `pages` is world-readable in firestore.rules — so the tenant check has to
            // happen here or a foreign tenant's blog leaks into this app.
            if (!belongsToTenant(page, tenantId)) return of([] as SectionModel[]);
            if (!page?.sections?.length) return of([] as SectionModel[]);

            // 2. Read exactly the sections of the blog page, live and in its curated order. Not one
            //    document stream per section (23 on scs for a teaser of 5 items, spec 1.53), and not
            //    the whole collection either: nothing else on the dashboard loads it any more.
            return store.sectionService.listByKeys(page.sections.map(key => replaceSubstring(key, '@TID@', tenantId)));
          }),
          map(sections => {
            // 3. Keep only this tenant's published article sections (listByKeys checks the tenant too).
            const articles = sections.filter(
              (s): s is ArticleSection =>
                s.type === 'article' && !s.isArchived && s.state === 'published' && belongsToTenant(s, tenantId)
            );
            const tagged = filterNewsByTag(articles, tag);
            return maxItems !== undefined ? tagged.slice(0, maxItems) : tagged;
          })
        );
      }
    })
  })),

  withComputed((state) => ({
    news: computed(() => state.newsResource.value() ?? []),
    isLoading: computed(() => state.newsResource.isLoading()),
    currentUser: computed(() => state.appStore.currentUser()),
    tenantId: computed(() => state.appStore.env.tenantId),
  })),

  withMethods((store) => ({
    setConfig(blogPageKey?: string, maxItems?: number, tag?: string): void {
      patchState(store, { blogPageKey, maxItems, tag });
    },

    reload(): void {
      store.newsResource.reload();
    },

    edit(_newsItem: SectionModel, _readOnly = true): void {
      console.log('NewsStore: edit is not yet implemented.', _newsItem, _readOnly);
    }
  }))
);
