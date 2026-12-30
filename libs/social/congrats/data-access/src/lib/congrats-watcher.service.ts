import { computed, effect, inject, Injectable, Injector } from '@angular/core';

import { APP_STORE_MIN } from '@okr/shared-data-access';
import { CongratsModel } from '@okr/shared-models';
import { isKioskOnly, zurichStoreDate } from '@okr/shared-util-core';

import { nextGreeting } from '@okr/social-congrats-util';

import type { ShowCongrats } from './congrats.provider';
import { CongratsService } from './congrats.service';

/** Waits for the cards of the signed-in person and shows each one once, in the app it was made in. */
@Injectable({ providedIn: 'root' })
export class CongratsWatcher {
  private readonly appStore = inject(APP_STORE_MIN);
  private readonly congratsService = inject(CongratsService);
  private readonly injector = inject(Injector);

  private load: (() => Promise<{ showCongrats: ShowCongrats }>) | undefined;
  /** in this session: also cards that could not be shown, they are tried again at the next start */
  private readonly tried = new Set<string>();
  private cards: CongratsModel[] = [];
  private isShowing = false;

  // the person, not the user document: a change of a user setting must not start the query again
  private readonly personKey = computed(() => {
    const user = this.appStore.currentUser();
    return user && !isKioskOnly(user) ? user.personKey : '';
  });

  public start(load: () => Promise<{ showCongrats: ShowCongrats }>): void {
    if (this.load) return;
    this.load = load;
    effect(onCleanup => {
      const personKey = this.personKey();
      this.cards = [];
      if (!personKey) return;
      let subscription: { unsubscribe(): void } | undefined;
      let isOver = false;
      onCleanup(() => { isOver = true; subscription?.unsubscribe(); });
      void this.isOwnSession().then(isOwn => {
        if (!isOwn || isOver) return;
        subscription = this.congratsService.received(personKey).subscribe(cards => {
          this.cards = cards;
          void this.showNext();
        });
      });
    }, { injector: this.injector });
  }

  /** An admin who looks at the app as this person must neither see nor use up the greeting. */
  private async isOwnSession(): Promise<boolean> {
    try {
      const token = await this.appStore.fbUser()?.getIdTokenResult();
      return !!token && !token.claims['impersonatedBy'];
    } catch {
      return false; // offline: the next start greets
    }
  }

  private next(): CongratsModel | undefined {
    return nextGreeting(this.cards, this.appStore.tenantId(), this.tried, zurichStoreDate());
  }

  private async showNext(): Promise<void> {
    if (this.isShowing || !this.load) return;
    this.isShowing = true;
    try {
      for (let card = this.next(); card; card = this.next()) {
        this.tried.add(card.okey);
        const { showCongrats } = await this.load();
        if (await showCongrats(this.injector, card)) await this.congratsService.markSeen(card.okey);
      }
    } catch (e) {
      console.warn('CongratsWatcher: card not shown', e);
    } finally {
      this.isShowing = false;
    }
  }
}
