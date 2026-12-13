import { Component, DestroyRef, computed, effect, inject, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { IonButton, IonCard, IonCardContent, IonContent, IonNote, ModalController } from '@ionic/angular';

import { SchieberHand, SchieberSettingsModal, SchieberTable, SchieberTrumpPicker } from '@okr/games-schieber-ui';
import {
  deckOf, rulesOf, rulesOfSettings, SchieberSettings, Side, sideOf, toSettings, TrumpMode, trumpI18nKey, Weis, weisTotal,
} from '@okr/games-schieber-util';
import { Header, openRulesModal } from '@okr/shared-ui';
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
  imports: [Header, IonContent, IonCard, IonCardContent, IonButton, IonNote, SchieberTable, SchieberHand, SchieberTrumpPicker],
  template: `
    <okr-header [i18n]="{ title: store.i18n.title() }" actionIcon="settings" [actionTitle]="store.i18n.settings_title()"
      (actionClicked)="openSettings()" [infoTitle]="store.i18n.rules_title()" (infoClicked)="showRules()" />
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
              <div class="sb-team"><span>{{ store.i18n.team_us() }}</span><strong>{{ store.totals().a }}</strong></div>
              <div class="sb-hand">
                @if (g.phase === 'play') {
                  {{ store.i18n.this_hand() }}: {{ g.cardPoints.a }} · {{ g.cardPoints.b }}
                }
              </div>
              <div class="sb-team"><span>{{ store.i18n.team_them() }}</span><strong>{{ store.totals().b }}</strong></div>
            </div>

            <div class="sb-status" role="status" aria-live="polite">{{ status() }}</div>
            @if (notes(); as n) {
              <div class="sb-info">{{ n }}</div>
            }

            <okr-schieber-table [trick]="g.trick" [lastTrick]="g.lastTrick" [names]="names()"
              [turn]="g.phase === 'play' || g.phase === 'trump' ? g.turn : null" [trump]="g.trump" [i18n]="store.i18n" [deck]="store.deck()"
              [starter]="g.phase === 'gameDone' ? null : g.announcer" [pushed]="g.pushed" [notes]="seatNotes()">
              @if (store.myChoice()) {
                <okr-schieber-trump-picker [canPush]="store.canPush()" [i18n]="store.i18n" [deck]="store.deck()" [multipliers]="rules().multipliers"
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
            }
          </ion-card-content>
        </ion-card>
      }
    </ion-content>
  `,
  styles: [`
    .sb-card { max-width: 1100px; margin: 4px auto; }
    .sb-card ion-card-content { padding: 6px; }
    .sb-note { display: block; margin-bottom: 6px; }
    .sb-center { max-width: 640px; margin: 0 auto 8px; text-align: center; cursor: pointer; }
    .sb-score { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 8px; }
    .sb-team { display: flex; flex-direction: column; align-items: center; }
    .sb-team strong { font-size: 1.4rem; }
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
  private readonly modalController = inject(ModalController);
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

  /** the rules of the running Partie (a stored legacy game has its own) */
  protected readonly rules = computed(() => { const g = this.store.game(); return g ? rulesOf(g) : this.store.rules(); });

  protected async showRules(): Promise<void> {
    const i18n = this.store.i18n;
    await openRulesModal(this.modalController, i18n.rules_title(),
      [i18n.rules_goal(), i18n.rules_trump(), i18n.rules_play(), i18n.rules_points(), i18n.rules_mult(), i18n.rules_weis(), i18n.rules_settings()]);
  }

  /** Opens the settings; «Mit Partner spielen» there starts the invitation. */
  protected async openSettings(): Promise<void> {
    const modal = await this.modalController.create({
      component: SchieberSettingsModal,
      componentProps: { i18n: this.store.i18n, settings: toSettings(this.store.rules(), this.store.deck()), canInvite: !this.store.live() },
    });
    await modal.present();
    const { data, role } = await modal.onWillDismiss<SchieberSettings>();
    if (role === 'invite') { void this.store.invite(); return; }
    if (role !== 'confirm' || !data) return;
    this.store.setDeck(deckOf(data));
    this.store.setRules(rulesOfSettings(data));
  }

  protected teamName(side: Side): string {
    return side === 'a' ? this.store.i18n.team_us() : this.store.i18n.team_them();
  }

  protected readonly status = computed(() => {
    const g = this.store.game();
    const i = this.store.i18n;
    if (!g) return '';
    if (g.phase === 'trump') {
      if (this.store.myChoice()) return g.pushed ? fill(i.partner_pushed(), { name: this.names()[2] }) : i.choose_trump();
      if (g.pushed && g.announcer === 0) return i.partner_chooses();
      return fill(i.turn_of(), { name: this.names()[g.turn] });
    }
    if (g.phase === 'play') return g.turn === 0 ? i.your_turn() : fill(i.turn_of(), { name: this.names()[g.turn] });
    return '';
  });

  /**
   * The Weis under each player: announced with its first card («weist 50»); once the first trick is
   * complete only the side with the highest Weis keeps it, and shows what it is («Dreiblatt Rosen 20»).
   */
  protected readonly seatNotes = computed(() => {
    const g = this.store.game();
    const notes = ['', '', '', ''];
    if (!g || (g.phase !== 'play' && g.phase !== 'handDone')) return notes;
    const i = this.store.i18n;
    for (const d of g.declared) {
      const points = weisTotal(d.weis);
      if (!points) continue;
      if (g.played.length < 4) {
        if (g.played.some(p => p.seat === d.seat)) notes[d.seat] = fill(i.weis_announced(), { points });
      } else if (g.weisSide === sideOf(d.seat)) {
        notes[d.seat] = d.weis.map(w => this.weisName(w)).join(' · ');
      }
    }
    return notes;
  });

  private weisName(w: Weis): string {
    const i = this.store.i18n;
    if (w.kind === 'four') return fill(i.weis_four(), { points: w.points });
    const suit = w.suit ? i[trumpI18nKey(w.suit, this.store.deck())]() : '';
    return fill(i.weis_sequence(), { n: w.length, suit, points: w.points });
  }

  /**
   * Weis and Stöck of the running hand. During the first trick each seat's Weis shows with its
   * first card; once the trick is complete only the side that scores it remains.
   */
  protected readonly notes = computed(() => {
    const g = this.store.game();
    if (!g || g.phase !== 'play') return '';
    const i = this.store.i18n;
    const parts: string[] = [];
    if (g.played.length >= 4 && g.weisSide) {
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

  protected trumpName(t: TrumpMode): string {
    return this.store.i18n[trumpI18nKey(t, this.store.deck())]();
  }
}
