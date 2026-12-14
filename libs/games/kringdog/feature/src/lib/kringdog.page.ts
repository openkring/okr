import { Component, DestroyRef, computed, effect, inject, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { IonButton, IonCard, IonCardContent, IonContent, IonNote } from '@ionic/angular';

import { KringDogBoard, KringDogChoice, KringDogHand, KringDogMoveChooser, KringDogPresence } from '@okr/games-kringdog-ui';
import { LiveMode, Rank, SeatAnswer, seatAnswer, teamOf } from '@okr/games-kringdog-util';
import { Header } from '@okr/shared-ui';
import { fill } from '@okr/shared-util-core';

import { KringDogOption, KringDogStore } from './kringdog.store';

/**
 * KringDog: solo (you and a computer partner against two computers) or live with other members on their own
 * devices (with a partner, against each other, four players). The (i) button opens the rules.
 *
 * While a live game runs the URL carries `?table=<id>`: a reload resumes the host's or the guest's seat, an
 * accepted invitation arrives that way, and the invitation toast (games-kringdog-invites) stays quiet on it.
 */
@Component({
  selector: 'okr-kringdog-page',
  standalone: true,
  providers: [KringDogStore],
  imports: [Header, IonContent, IonCard, IonCardContent, IonButton, IonNote, KringDogBoard, KringDogHand, KringDogMoveChooser],
  template: `
    <okr-header [i18n]="{ title: store.i18n.title() }" actionIcon="info-circle" [actionTitle]="store.i18n.rules_button()"
      (actionClicked)="store.openRules()" />
    <ion-content>
      @if (store.liveNote(); as n) {
        <ion-note color="warning" class="kd-note" (click)="store.dismissNote()">{{ noteText() }}</ion-note>
      }
      @if (store.waiting()) {
        <ion-card class="kd-card kd-setup">
          <ion-card-content>
            <h2>{{ store.i18n.live_waiting_title() }}</h2>
            @for (a of answers(); track a.seat) {
              <div class="kd-answer" role="status">
                <span><strong>{{ a.name }}</strong> · {{ a.text }}</span>
                @if (a.answer === 'no' || a.answer === 'expired') {
                  <ion-button fill="clear" size="small" (click)="store.reinvite(a.seat)">{{ store.i18n.live_invite_other() }}</ion-button>
                }
              </div>
            }
            <ion-button expand="block" fill="outline" (click)="store.cancelInvite()">{{ store.i18n.cancel() }}</ion-button>
          </ion-card-content>
        </ion-card>
      } @else if (store.aborted()) {
        <ion-card class="kd-card kd-setup">
          <ion-card-content>
            <p role="status">{{ store.live()?.role === 'host' ? store.i18n.live_aborted_host() : store.i18n.live_aborted() }}</p>
            <ion-button expand="block" (click)="store.leave()">{{ store.i18n.live_back() }}</ion-button>
          </ion-card-content>
        </ion-card>
      } @else if (store.live() && !store.game()) {
        <ion-card class="kd-card kd-setup">
          <ion-card-content>
            <p role="status">{{ store.i18n.live_waiting_all() }}</p>
            <ion-button expand="block" fill="outline" (click)="store.leave()">{{ store.i18n.live_leave() }}</ion-button>
          </ion-card-content>
        </ion-card>
      } @else if (store.game(); as g) {
        <ion-card class="kd-card">
          <ion-card-content>
            @for (n of liveNotes(); track $index) {
              <ion-note color="warning" class="kd-note">{{ n }}</ion-note>
            }
            @if (g.phase === 'over') {
              <div class="kd-done" role="status">
                <strong>{{ g.winner === myTeam() ? store.i18n.team_won() : store.i18n.team_lost() }}</strong>
                @if (store.live()) {
                  <ion-button expand="block" (click)="store.leave()">{{ store.i18n.live_back() }}</ion-button>
                } @else {
                  <ion-button expand="block" (click)="store.newSolo()">{{ store.i18n.play_again() }}</ion-button>
                }
              </div>
            }

            <okr-kringdog-board [marbles]="store.shownMarbles()" [bottomSeat]="store.mySeat()" [selectable]="store.selectable()"
              [lastPlayed]="g.lastPlayed" [seatNames]="store.seatNames()" [presence]="presence()" [jokerLabel]="store.i18n.card_joker()"
              [seatLabel]="store.i18n.seat_n()" (marbleClicked)="store.chooseMarble($event)" />

            <div class="kd-prompt" role="status" aria-live="polite">{{ prompt() }}</div>

            @if (choices().length) {
              <okr-kringdog-move-chooser class="kd-chooser" [options]="choices()" [title]="chooserTitle()" (chosen)="choose($event)" />
            }
            @if (store.canUndo()) {
              <ion-button fill="clear" size="small" class="kd-center" (click)="store.undo()">{{ store.i18n.choose_undo() }}</ion-button>
            }

            @if (store.canDiscard()) {
              <ion-button expand="block" class="kd-discard" (click)="store.discard()">{{ store.i18n.discard() }}</ion-button>
            }

            <okr-kringdog-hand [cards]="g.hands[store.mySeat()]" [playable]="store.playable()"
              [selectedId]="store.selectedCardId() ?? g.given[store.mySeat()]" [jokerLabel]="store.i18n.card_joker()"
              (cardClicked)="store.selectCard($event)" />

            @if (g.phase !== 'over') {
              @if (store.live()) {
                <ion-button fill="clear" size="small" class="kd-center" (click)="store.leave()">{{ store.i18n.live_leave() }}</ion-button>
              } @else {
                <ion-button fill="clear" size="small" class="kd-center" (click)="store.restart()">{{ store.i18n.new_game() }}</ion-button>
              }
            }
          </ion-card-content>
        </ion-card>
      } @else {
        <ion-card class="kd-card kd-setup">
          <ion-card-content>
            <h2>{{ store.i18n.setup_title() }}</h2>
            <p>{{ store.i18n.mode_solo() }}</p>
            <ion-button expand="block" (click)="store.newSolo()">{{ store.i18n.start() }}</ion-button>
            <h2 class="kd-live-title">{{ store.i18n.live_title() }}</h2>
            <p>{{ store.i18n.live_hint() }}</p>
            @for (m of liveModes(); track m.mode) {
              <ion-button expand="block" [fill]="m.mode === store.mode() ? 'solid' : 'outline'" (click)="store.invite(m.mode)">{{ m.label }}</ion-button>
              <p class="kd-mode-text">{{ m.text }}</p>
            }
          </ion-card-content>
        </ion-card>
      }
    </ion-content>
  `,
  styles: [`
    .kd-card { max-width: 720px; margin: 4px auto; }
    .kd-card ion-card-content { padding: 6px; }
    .kd-setup { max-width: 420px; text-align: center; }
    .kd-prompt { text-align: center; font-weight: 600; margin: 6px 0; min-height: 1.4em; }
    .kd-chooser { margin: 0 auto 6px; }
    .kd-center { display: block; margin: 0 auto; }
    .kd-discard { max-width: 420px; margin: 4px auto; }
    .kd-note { display: block; margin: 0 auto 6px; max-width: 640px; text-align: center; cursor: pointer; }
    .kd-answer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px; margin: 4px 0; text-align: left; }
    .kd-live-title { margin-top: 20px; }
    .kd-mode-text { font-size: 0.85rem; color: var(--ion-color-medium); margin: 0 0 8px; }
    .kd-done { text-align: center; padding: 8px; display: flex; flex-direction: column; gap: 4px; max-width: 420px; margin: 0 auto; }
  `],
})
export class KringDogPage {
  protected readonly store = inject(KringDogStore);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly tableParam = toSignal(this.route.queryParamMap, { initialValue: this.route.snapshot.queryParamMap });

  constructor() {
    // the game belongs to the signed-in user (the route requires one); a switch of user loads theirs.
    // `?table=` also arrives while the page is open: an invitation accepted from the toast
    effect(() => {
      const uid = this.store.appStore.fbUser()?.uid;
      const tableId = this.tableParam().get('table');
      if (uid) untracked(() => this.store.load(uid, tableId));
    });
    // the URL follows the live game: `?table=<id>` while it runs, none without
    effect(() => {
      if (!this.store.userId()) return;
      const tableId = this.store.live()?.tableId ?? null;
      untracked(() => {
        if ((this.tableParam().get('table') ?? null) === tableId) return;
        void this.router.navigate([], { relativeTo: this.route, queryParams: { table: tableId }, replaceUrl: true });
      });
    });
    inject(DestroyRef).onDestroy(() => this.store.stop());
  }

  protected readonly liveModes = computed((): { mode: LiveMode; label: string; text: string }[] => {
    const i = this.store.i18n;
    return [
      { mode: 'with', label: i.mode_with(), text: i.mode_with_text() },
      { mode: 'against', label: i.mode_against(), text: i.mode_against_text() },
      { mode: 'four', label: i.mode_four(), text: i.mode_four_text() },
    ];
  });

  /** host, while invited: each guest seat with its answer */
  protected readonly answers = computed((): { seat: number; name: string; answer: SeatAnswer; text: string }[] => {
    const l = this.store.live();
    const i = this.store.i18n;
    const now = this.store.nowMs() || Date.now();
    // after a reload the invitation time comes with the first table snapshot: until then no answer is shown
    if (!l?.invitedAt) return [];
    const texts: Record<SeatAnswer, string> = {
      waiting: i.live_seat_waiting(), yes: i.live_seat_yes(), no: i.live_seat_no(), expired: i.live_seat_expired(),
    };
    return l.seats.flatMap((s, seat) => {
      const answer = seatAnswer(s, l.invitedAt, now);
      return answer ? [{ seat, name: s.name ?? '', answer, text: texts[answer] }] : [];
    });
  });

  protected readonly presence = computed((): KringDogPresence[] => this.store.live()?.presence ?? [null, null, null, null]);

  /** live notes above the board: who is away, whom the computer plays */
  protected readonly liveNotes = computed((): string[] => {
    const l = this.store.live();
    const i = this.store.i18n;
    if (!l || l.status !== 'playing') return [];
    if (this.store.replacedMe()) return [i.live_you_replaced()];
    const names = this.store.seatNames();
    const notes: string[] = [];
    l.seats.forEach((s, seat) => {
      if (seat === this.store.mySeat() || s.kind === 'computer') return;
      if ((l.replaced as number[]).includes(seat)) notes.push(fill(i.live_computer_plays(), { name: s.name ?? names[seat] }));
      else if (l.presence[seat] === 'away') notes.push(fill(i.live_away(), { name: s.name ?? names[seat] }));
    });
    return notes;
  });

  protected readonly noteText = computed(() => {
    const n = this.store.liveNote();
    return n ? fill(this.store.i18n[n.key](), { name: n.name }) : '';
  });

  protected readonly myTeam = computed(() => teamOf(this.store.mySeat()));

  protected readonly prompt = computed(() => {
    const g = this.store.game();
    const i = this.store.i18n;
    if (!g || g.phase === 'over') return '';
    if (this.store.sent()) return i.live_sending();
    if (this.store.replacedMe()) return '';
    if (g.phase === 'exchange') return this.store.mustGive() ? i.give_partner_card() : i.wait_exchange();
    if (!this.store.myTurn()) return fill(i.turn_of(), { name: this.store.seatNames()[g.turn] });
    if (this.store.canDiscard()) return i.no_move();
    if (this.store.selectedCardId() === null) return i.your_turn();
    return this.store.selectable().length ? i.choose_marble() : '';
  });

  protected readonly chooserTitle = computed(() => {
    const i = this.store.i18n;
    if (this.store.isSeven()) {
      const left = this.store.sevenLeft();
      return left === 1 ? i.choose_seven_left_one() : fill(i.choose_seven_left(), { n: left });
    }
    if (this.store.cardPlays().length > 1 && !this.store.activeAs()) return i.choose_joker_as();
    return i.choose_how();
  });

  /** the chooser's buttons, labelled */
  protected readonly choices = computed((): KringDogChoice[] => {
    const options = this.store.options();
    return options.map(o => ({ value: o, label: this.label(o, options) }));
  });

  protected choose(value: unknown): void {
    this.store.choose(value as KringDogOption);
  }

  private rankLabel(rank: Rank): string {
    const key = RANK_KEYS[rank];
    return key ? this.store.i18n[key]() : rank;
  }

  private label(o: KringDogOption, all: KringDogOption[]): string {
    const i = this.store.i18n;
    if (o.kind === 'rank') return this.rankLabel(o.as);
    const step = o.kind === 'part' ? { steps: o.part.steps, intoHome: o.part.intoHome } : o.move.kind === 'step' ? o.move : null;
    if (!step) return o.kind === 'move' && o.move.kind === 'out' ? i.choose_out() : i.choose_swap();
    const as = this.store.activeAs();
    let base = String(Math.abs(step.steps));
    if (step.steps < 0) base = i.choose_back();
    else if (as === '4') base = i.choose_forward();
    else if (as === 'A') base = step.steps === 1 ? i.choose_one() : i.choose_eleven();
    // the same steps once into home and once along the ring: say which
    const twin = all.some(x => x !== o && sameSteps(x, step.steps));
    return twin ? `${base} · ${step.intoHome ? i.choose_into_home() : i.choose_along_ring()}` : base;
  }
}

/** the court cards and the Ace by name, the number cards by their number */
const RANK_KEYS: Partial<Record<Rank, 'rank_ace' | 'rank_king' | 'rank_queen' | 'rank_jack'>> = {
  A: 'rank_ace', K: 'rank_king', Q: 'rank_queen', J: 'rank_jack',
};

function sameSteps(o: KringDogOption, steps: number): boolean {
  if (o.kind === 'part') return o.part.steps === steps;
  return o.kind === 'move' && o.move.kind === 'step' && o.move.steps === steps;
}
