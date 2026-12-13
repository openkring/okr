import { Component, DestroyRef, computed, effect, inject, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { IonButton, IonCard, IonCardContent, IonContent, IonLabel, IonNote, IonSegment, IonSegmentButton } from '@ionic/angular';

import { SchieberHand, SchieberTable, SchieberTrumpPicker } from '@okr/games-schieber-ui';
import { CARD_DECKS, CardDeck, isCardDeck, Side, sideOf, TrumpMode, trumpI18nKey, weisTotal } from '@okr/games-schieber-util';
import { Header } from '@okr/shared-ui';
import { fill } from '@okr/shared-util-core';

import { SchieberStore } from './schieber.store';

/**
 * Schieber: you (bottom) and your partner (top) against two computers. The partner is a computer, or a member
 * invited to play live on their own device (`?table=<id>` takes the guest's seat).
 */
@Component({
  selector: 'okr-schieber-page',
  standalone: true,
  providers: [SchieberStore],
  imports: [Header, IonContent, IonCard, IonCardContent, IonButton, IonNote, IonSegment, IonSegmentButton, IonLabel, SchieberTable, SchieberHand, SchieberTrumpPicker],
  template: `
    <okr-header [i18n]="{ title: store.i18n.title() }" />
    <ion-content>
      @if (store.liveNote(); as n) {
        <ion-note color="warning" class="sb-note sb-center" (click)="store.dismissNote()">{{ liveNoteText() }}</ion-note>
      }
      @if (store.waiting()) {
        <ion-card class="sb-card">
          <ion-card-content class="sb-done">
            <div role="status">{{ waitingText() }}</div>
            <ion-button expand="block" fill="outline" (click)="store.cancelLive()">{{ store.i18n.cancel() }}</ion-button>
          </ion-card-content>
        </ion-card>
      } @else if (store.aborted()) {
        <ion-card class="sb-card">
          <ion-card-content class="sb-done">
            <div role="status">{{ store.i18n.aborted_text() }}</div>
            <ion-button expand="block" (click)="store.cancelLive()">{{ store.i18n.back_to_solo() }}</ion-button>
          </ion-card-content>
        </ion-card>
      } @else if (!store.game() && store.live()) {
        <ion-card class="sb-card">
          <ion-card-content class="sb-done">
            <div role="status">{{ waitingText() }}</div>
            <ion-button expand="block" fill="outline" (click)="store.leave()">{{ store.i18n.leave() }}</ion-button>
          </ion-card-content>
        </ion-card>
      } @else if (store.game(); as g) {
        <ion-card class="sb-card">
          <ion-card-content>
            @if (!store.storageOk()) {
              <ion-note color="warning" class="sb-note">{{ store.i18n.storage_failed() }}</ion-note>
            }
            @if (store.live()?.partner === 'away' && store.live()?.status === 'playing') {
              <ion-note color="warning" class="sb-note">{{ store.i18n.partner_away() }}</ion-note>
            }

            <div class="sb-score">
              <div class="sb-team">
                <span>{{ store.i18n.team_us() }}</span><strong>{{ store.totals().a }}</strong>
                <span class="sb-trump">{{ trumpSide() === 'a' ? trumpLabel() : '' }}</span>
              </div>
              <div class="sb-hand">
                @if (g.phase === 'play') {
                  {{ store.i18n.this_hand() }}: {{ g.cardPoints.a }} · {{ g.cardPoints.b }}
                }
              </div>
              <div class="sb-team">
                <span>{{ store.i18n.team_them() }}</span><strong>{{ store.totals().b }}</strong>
                <span class="sb-trump">{{ trumpSide() === 'b' ? trumpLabel() : '' }}</span>
              </div>
            </div>

            <div class="sb-status" role="status" aria-live="polite">{{ status() }}</div>
            @if (notes(); as n) {
              <div class="sb-info">{{ n }}</div>
            }

            <okr-schieber-table [trick]="g.trick" [lastTrick]="g.lastTrick" [names]="names()"
              [turn]="g.phase === 'play' || g.phase === 'trump' ? g.turn : null" [trump]="g.trump" [i18n]="store.i18n" [deck]="store.deck()">
              @if (store.myChoice()) {
                <okr-schieber-trump-picker [canPush]="store.canPush()" [i18n]="store.i18n" [deck]="store.deck()"
                  (choose)="store.chooseTrump($event)" (push)="store.push()" />
              }
            </okr-schieber-table>

            @if (g.phase === 'handDone' && store.lastHand(); as h) {
              <div class="sb-done">
                <div>{{ store.i18n.hand_done() }}: {{ store.i18n.team_us() }} {{ h.a }} · {{ store.i18n.team_them() }} {{ h.b }}</div>
                @if (h.match) {
                  <div>{{ store.i18n.match() }}: {{ teamName(h.match) }}</div>
                }
                @if (store.live()?.role !== 'guest') {
                  <ion-button expand="block" [disabled]="!store.canNextHand()" (click)="store.nextHand()">{{ store.i18n.next_hand() }}</ion-button>
                }
              </div>
            }

            @if (g.phase === 'gameDone') {
              <div class="sb-done">
                <strong>{{ g.winner === 'a' ? store.i18n.won() : store.i18n.lost() }}</strong>
                <div>{{ gameDoneText() }}</div>
                <table class="sb-sheet">
                  <thead>
                    <tr><th>{{ store.i18n.hand_no() }}</th><th>{{ store.i18n.trump() }}</th><th>{{ store.i18n.team_us() }}</th><th>{{ store.i18n.team_them() }}</th></tr>
                  </thead>
                  <tbody>
                    @for (h of store.handScores(); track $index) {
                      <tr>
                        <td>{{ $index + 1 }}</td>
                        <td>{{ trumpName(h.trump) }} · {{ teamName(h.trumpSide) }}</td>
                        <td>{{ h.points.a }}@if (h.matchSide === 'a') { <small>{{ store.i18n.match() }}</small> }</td>
                        <td>{{ h.points.b }}@if (h.matchSide === 'b') { <small>{{ store.i18n.match() }}</small> }</td>
                      </tr>
                    }
                  </tbody>
                  <tfoot>
                    <tr><th colspan="2">{{ store.i18n.total() }}</th><th>{{ store.totals().a }}</th><th>{{ store.totals().b }}</th></tr>
                  </tfoot>
                </table>
                @if (store.savedAt()) {
                  <ion-note>{{ store.i18n.saved() }}</ion-note>
                }
                @if (store.live()) {
                  <ion-button expand="block" (click)="store.leave()">{{ store.i18n.back_to_solo() }}</ion-button>
                } @else {
                  <ion-button expand="block" (click)="store.newGame()">{{ store.i18n.new_game() }}</ion-button>
                }
              </div>
            }

            <okr-schieber-hand [cards]="g.hands[0]" [legal]="store.legal()" [disabled]="!store.myTurn()" [deck]="store.deck()"
              (cardPlayed)="store.play($event)" />

            @if (store.live()) {
              @if (g.phase !== 'gameDone') {
                <ion-button fill="clear" size="small" class="sb-restart" (click)="store.leave()">{{ store.i18n.leave() }}</ion-button>
              }
            } @else {
              @if (g.phase !== 'gameDone') {
                <ion-button fill="clear" size="small" class="sb-restart" (click)="store.restart()">{{ store.i18n.new_game() }}</ion-button>
              }
              <ion-button fill="clear" size="small" class="sb-restart" (click)="store.invite()">{{ store.i18n.with_partner() }}</ion-button>
            }

            <ion-segment class="sb-deck" [value]="store.deck()" (ionChange)="setDeck($event.detail.value)">
              @for (d of decks; track d) {
                <ion-segment-button [value]="d"><ion-label>{{ deckName(d) }}</ion-label></ion-segment-button>
              }
            </ion-segment>
          </ion-card-content>
        </ion-card>
      }
    </ion-content>
  `,
  styles: [`
    .sb-card { max-width: 1100px; margin: 4px auto; }
    .sb-card ion-card-content { padding: 6px; }
    .sb-deck { max-width: 420px; margin: 8px auto 0; }
    .sb-note { display: block; margin-bottom: 6px; }
    .sb-center { max-width: 640px; margin: 0 auto 8px; text-align: center; cursor: pointer; }
    .sb-score { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 8px; }
    .sb-team { display: flex; flex-direction: column; align-items: center; }
    .sb-team strong { font-size: 1.4rem; }
    .sb-trump { font-size: 0.75rem; font-weight: 600; color: var(--ion-color-primary); min-height: 1.2em; }
    .sb-sheet { margin: 6px auto; border-collapse: collapse; font-size: 0.85rem; }
    .sb-sheet th, .sb-sheet td { padding: 2px 10px; text-align: right; }
    .sb-sheet th:nth-child(2), .sb-sheet td:nth-child(2) { text-align: left; }
    .sb-sheet thead th, .sb-sheet tfoot th { border-bottom: 1px solid var(--ion-color-step-200, #ccc); }
    .sb-sheet tfoot th { border-top: 1px solid var(--ion-color-step-200, #ccc); border-bottom: none; }
    .sb-sheet small { color: var(--ion-color-medium); margin-left: 4px; }
    .sb-hand { font-size: 0.8rem; color: var(--ion-color-medium); text-align: center; }
    .sb-status { text-align: center; font-weight: 600; margin-top: 6px; min-height: 1.4em; }
    .sb-info { text-align: center; font-size: 0.85rem; color: var(--ion-color-medium); }
    .sb-done { text-align: center; padding: 8px; display: flex; flex-direction: column; gap: 4px; }
    .sb-restart { display: block; margin: 4px auto 0; }
  `],
})
export class SchieberPage {
  protected readonly store = inject(SchieberStore);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly tableParam = toSignal(this.route.queryParamMap, { initialValue: this.route.snapshot.queryParamMap });

  constructor() {
    // the game belongs to the signed-in user (the route requires one); a switch of user reloads it
    // `?table=` also arrives while the page is open: an invitation accepted from the toast
    effect(() => {
      const uid = this.store.appStore.fbUser()?.uid;
      const tableId = this.tableParam();
      if (uid) untracked(() => this.load(uid, tableId));
    });
    inject(DestroyRef).onDestroy(() => this.store.stop());
  }

  /** Loads the user's game; `?table=<id>` (an accepted invitation) then takes the guest's seat at that table. */
  private load(uid: string, params: { get(name: string): string | null }): void {
    const tableId = params.get('table');
    this.store.load(uid, tableId);
    if (!tableId) return;
    // the seat is kept by the store; a reload must not join again
    void this.router.navigate([], { relativeTo: this.route, queryParams: {}, replaceUrl: true });
  }

  protected readonly names = computed(() => this.store.names());

  protected readonly waitingText = computed(() => {
    const l = this.store.live();
    const i = this.store.i18n;
    return fill(l?.role === 'host' ? i.waiting_for() : i.waiting_host(), { name: l?.partnerName ?? '' });
  });

  protected readonly liveNoteText = computed(() => {
    const n = this.store.liveNote();
    return n ? fill(this.store.i18n[n.key](), { name: n.name }) : '';
  });

  protected readonly decks = CARD_DECKS;
  protected deckName(d: CardDeck): string {
    return d === 'fr' ? this.store.i18n.deck_fr() : this.store.i18n.deck_de();
  }
  protected setDeck(value: unknown): void {
    if (isCardDeck(value)) this.store.setDeck(value);
  }

  protected teamName(side: Side): string {
    return side === 'a' ? this.store.i18n.team_us() : this.store.i18n.team_them();
  }

  protected readonly status = computed(() => {
    const g = this.store.game();
    const i = this.store.i18n;
    if (!g) return '';
    if (g.phase === 'trump') {
      if (this.store.myChoice()) return i.choose_trump();
      if (g.pushed && g.announcer === 0) return i.partner_chooses();
      return fill(i.turn_of(), { name: this.names()[g.turn] });
    }
    if (g.phase === 'play') return g.turn === 0 ? i.your_turn() : fill(i.turn_of(), { name: this.names()[g.turn] });
    return '';
  });

  /**
   * Weis and Stöck of the running hand. During the first trick each seat's Weis shows with its
   * first card; once the trick is complete only the side that scores it remains.
   */
  protected readonly notes = computed(() => {
    const g = this.store.game();
    if (!g || g.phase !== 'play') return '';
    const i = this.store.i18n;
    const parts: string[] = [];
    if (g.played.length < 4) {
      for (const { seat } of g.played) {
        const points = weisTotal(g.declared.find(d => d.seat === seat)?.weis ?? []);
        if (points) parts.push(fill(i.weis_seat(), { name: this.names()[seat], points }));
      }
    } else if (g.weisSide) {
      const side = g.weisSide;
      const points = g.declared.filter(d => sideOf(d.seat) === side).reduce((s, d) => s + weisTotal(d.weis), 0);
      parts.push(fill(i.weis(), { points, team: this.teamName(side) }));
    }
    if (g.stoeckSide) parts.push(`${i.stoeck()}: ${this.teamName(g.stoeckSide)}`);
    return parts.join(' · ');
  });

  /** the last hand of the Partie: the running total is already in the score strip */
  protected readonly gameDoneText = computed(() => {
    const h = this.store.lastHand();
    return fill(this.store.i18n.game_done(), { a: h?.a ?? 0, b: h?.b ?? 0 });
  });

  /** the side that made trump in the current hand (also while its result shows) */
  protected readonly trumpSide = computed((): Side | null => {
    const g = this.store.game();
    return g && g.trumpMaker !== null && g.phase !== 'gameDone' ? sideOf(g.trumpMaker) : null;
  });
  protected readonly trumpLabel = computed(() => {
    const t = this.store.game()?.trump;
    return t ? this.trumpName(t) : '';
  });
  protected trumpName(t: TrumpMode): string {
    return this.store.i18n[trumpI18nKey(t, this.store.deck())]();
  }
}
