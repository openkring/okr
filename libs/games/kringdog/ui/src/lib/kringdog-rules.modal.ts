import { Component, computed, input } from '@angular/core';
import { IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonContent, ModalController } from '@ionic/angular';

import { Card, KringDogI18n } from '@okr/games-kringdog-util';
import { Header } from '@okr/shared-ui';

import { KringDogCard } from './kringdog-card';

type I18nKey = keyof KringDogI18n;

/** the rule sections in reading order; the card table follows the cards section */
const SECTIONS: { title: I18nKey; body: I18nKey; cards?: true }[] = [
  { title: 'rules_goal_title', body: 'rules_goal_body' },
  { title: 'rules_board_title', body: 'rules_board_body' },
  { title: 'rules_deal_title', body: 'rules_deal_body' },
  { title: 'rules_cards_title', body: 'rules_cards_body', cards: true },
  { title: 'rules_blocking_title', body: 'rules_blocking_body' },
  { title: 'rules_sending_title', body: 'rules_sending_body' },
  { title: 'rules_home_title', body: 'rules_home_body' },
  { title: 'rules_helping_title', body: 'rules_helping_body' },
  { title: 'rules_winning_title', body: 'rules_winning_body' },
];

const card = (id: number, rank: Card['rank']): Card => ({ id, rank, suit: rank === 'JOKER' ? null : 'S' });

/** the card table: one or more sample faces and what they do */
const CARD_ROWS: { cards: Card[]; text: I18nKey }[] = [
  { cards: [card(0, 'A')], text: 'rules_card_ace' },
  { cards: [card(1, 'K')], text: 'rules_card_king' },
  { cards: [card(2, 'Q')], text: 'rules_card_queen' },
  { cards: [card(3, 'J')], text: 'rules_card_jack' },
  { cards: [card(4, '4')], text: 'rules_card_four' },
  { cards: [card(5, '7')], text: 'rules_card_seven' },
  { cards: [card(6, '2'), card(7, '3'), card(8, '5')], text: 'rules_card_number' },
  { cards: [card(9, 'JOKER')], text: 'rules_card_joker' },
];

/**
 * The (i) rules of KringDog: read-only, short sections and a card table. Nothing to save, so the
 * only control is the header's close button. The caller passes the resolved `i18n` as componentProps.
 */
@Component({
  selector: 'okr-kringdog-rules-modal',
  standalone: true,
  imports: [Header, IonContent, IonCard, IonCardHeader, IonCardTitle, IonCardContent, KringDogCard],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    /* the texts separate paragraphs with a line break */
    .body { white-space: pre-line; font-size: 14px; line-height: 1.5; }
    ion-card-title { font-size: 17px; }
    .cards { display: grid; grid-template-columns: auto 1fr; gap: 8px 12px; align-items: center; margin-top: 12px; }
    .faces { display: flex; gap: 3px; }
    .faces okr-kringdog-card { width: 30px; }
    .text { font-size: 14px; line-height: 1.4; }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n().rules_title() }" [isModal]="true" />
    <ion-content class="ion-padding">
      @for (s of sections(); track s.title) {
        <ion-card>
          <ion-card-header>
            <ion-card-title>{{ s.title }}</ion-card-title>
          </ion-card-header>
          <ion-card-content>
            <div class="body">{{ s.body }}</div>
            @if (s.cards) {
              <div class="cards">
                @for (row of cardRows(); track row.text) {
                  <div class="faces">
                    @for (c of row.cards; track c.id) {
                      <okr-kringdog-card [card]="c" [jokerLabel]="i18n().card_joker()" />
                    }
                  </div>
                  <div class="text">{{ row.text }}</div>
                }
              </div>
            }
          </ion-card-content>
        </ion-card>
      }
    </ion-content>
  `,
})
export class KringDogRulesModal {
  public readonly i18n = input.required<KringDogI18n>();

  protected readonly sections = computed(() => {
    const t = this.i18n();
    return SECTIONS.map(s => ({ title: t[s.title](), body: t[s.body](), cards: !!s.cards }));
  });
  protected readonly cardRows = computed(() => {
    const t = this.i18n();
    return CARD_ROWS.map(r => ({ cards: r.cards, text: t[r.text]() }));
  });
}

/** Opens the rules; exported so the page opens the modal the same way everywhere. */
export async function openKringDogRules(modalController: ModalController, i18n: KringDogI18n): Promise<void> {
  const modal = await modalController.create({ component: KringDogRulesModal, componentProps: { i18n } });
  await modal.present();
  await modal.onDidDismiss();
}
