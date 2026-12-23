import { computed, inject } from '@angular/core';
import { ModalController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { HttpClient } from '@angular/common/http';

import { STORAGE } from '@okr/shared-config';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { ARTICLE_CONFIG_SHAPE, ArticleConfig, ImageConfig } from '@okr/shared-models';

import { SECTION_STORE_I18N_KEYS } from '@okr/cms-section-util';
import { resolveImageStyle } from '@okr/shared-util-core';

export interface ArticleState {
  config: ArticleConfig;
}

export const initialState: ArticleState = {
  config: ARTICLE_CONFIG_SHAPE
};

export const ArticleStore = signalStore(
  withState(initialState),
  withProps(() => ({
    storage: inject(STORAGE),
    appStore: inject(AppStore),
    modalController: inject(ModalController),
    httpClient: inject(HttpClient),
    // only the zoom title: the full SECTION_I18N_KEYS map would land in the boot bundle (article is eager)
    i18n: inject(I18nService).translateAll({ article_zoomed: SECTION_STORE_I18N_KEYS.article_zoomed }),
  })),

  withComputed((store) => {
    return {
      imgixBaseUrl: computed(() => store.appStore.services.imgixBaseUrl()),
      currentUser: computed(() => store.appStore.currentUser()),
      imageStyle: computed(() => resolveImageStyle(store.config()?.imageStyle)),   // stored partial over the defaults (1.171)

      images: computed((): ImageConfig[] => store.config()?.images ?? [])
    };
  }),
  withComputed((store) => {
    return {
      // Single image (only when exactly 1 image is configured)
      image: computed(() => {
        const imgs = store.images();
        return imgs.length === 1 ? imgs[0] : undefined;
      })
    };
  }),

  withMethods((store) => {
    return {
      /******************************* Setters *************************** */

      setConfig(config?: ArticleConfig): void {
        config ??= ARTICLE_CONFIG_SHAPE;
        patchState(store, { config }); 
      }
    }
  })
);
