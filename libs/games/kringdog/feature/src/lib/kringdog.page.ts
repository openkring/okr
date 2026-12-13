import { Component, DestroyRef, computed, effect, inject, untracked } from '@angular/core';
import { IonButton, IonCard, IonCardContent, IonContent } from '@ionic/angular';

import { KringDogBoard, KringDogChoice, KringDogHand, KringDogMoveChooser } from '@okr/games-kringdog-ui';
import { teamOf } from '@okr/games-kringdog-util';
import { Header } from '@okr/shared-ui';
import { fill } from '@okr/shared-util-core';

import { KringDogOption, KringDogStore } from './kringdog.store';

/**
 * KringDog: you (seat 0) and your computer partner (seat 2) against two computers. The (i) button opens
 * the rules. The live modes (with a partner, against each other, four players) follow later.
 */
@Component({
  selector: 'okr-kringdog-page',
  standalone: true,
  providers: [KringDogStore],
  imports: [Header, IonContent, IonCard, IonCardContent, IonButton, KringDogBoard, KringDogHand, KringDogMoveChooser],
  template: `
    <okr-header [i18n]="{ title: store.i18n.title() }" actionIcon="info-circle" [actionTitle]="store.i18n.rules_button()"
      (actionClicked)="store.openRules()" />
    <ion-content>
      @if (store.game(); as g) {
        <ion-card class="kd-card">
          <ion-card-content>
            @if (g.phase === 'over') {
              <div class="kd-done" role="status">
                <strong>{{ g.winner === myTeam() ? store.i18n.team_won() : store.i18n.team_lost() }}</strong>
                <ion-button expand="block" (click)="store.newSolo()">{{ store.i18n.play_again() }}</ion-button>
              </div>
            }

            <okr-kringdog-board [marbles]="store.shownMarbles()" [bottomSeat]="store.mySeat()" [selectable]="store.selectable()"
              [lastPlayed]="g.lastPlayed" [seatNames]="store.seatNames()" [jokerLabel]="store.i18n.card_joker()"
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
              <ion-button fill="clear" size="small" class="kd-center" (click)="store.restart()">{{ store.i18n.new_game() }}</ion-button>
            }
          </ion-card-content>
        </ion-card>
      } @else {
        <ion-card class="kd-card kd-setup">
          <ion-card-content>
            <h2>{{ store.i18n.setup_title() }}</h2>
            <p>{{ store.i18n.mode_solo() }}</p>
            <ion-button expand="block" (click)="store.newSolo()">{{ store.i18n.start() }}</ion-button>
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
    .kd-done { text-align: center; padding: 8px; display: flex; flex-direction: column; gap: 4px; max-width: 420px; margin: 0 auto; }
  `],
})
export class KringDogPage {
  protected readonly store = inject(KringDogStore);

  constructor() {
    // the game belongs to the signed-in user (the route requires one); a switch of user loads theirs
    effect(() => {
      const uid = this.store.appStore.fbUser()?.uid;
      if (uid) untracked(() => this.store.load(uid));
    });
    inject(DestroyRef).onDestroy(() => this.store.stop());
  }

  protected readonly myTeam = computed(() => teamOf(this.store.mySeat()));

  protected readonly prompt = computed(() => {
    const g = this.store.game();
    const i = this.store.i18n;
    if (!g || g.phase === 'over') return '';
    if (g.phase === 'exchange') return this.store.mustGive() ? i.give_partner_card() : i.wait_exchange();
    if (!this.store.myTurn()) return fill(i.turn_of(), { name: this.store.seatNames()[g.turn] });
    if (this.store.canDiscard()) return i.no_move();
    if (this.store.selectedCardId() === null) return i.your_turn();
    return this.store.selectable().length ? i.choose_marble() : '';
  });

  protected readonly chooserTitle = computed(() => {
    const i = this.store.i18n;
    if (this.store.isSeven()) return fill(i.choose_seven_left(), { n: this.store.sevenLeft() });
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

  private label(o: KringDogOption, all: KringDogOption[]): string {
    const i = this.store.i18n;
    if (o.kind === 'rank') return o.as;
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

function sameSteps(o: KringDogOption, steps: number): boolean {
  if (o.kind === 'part') return o.part.steps === steps;
  return o.kind === 'move' && o.move.kind === 'step' && o.move.steps === steps;
}
