import { Component, input, output } from '@angular/core';
import { IonButton } from '@ionic/angular';

export interface KringDogChoice {
  label: string;
  value: unknown;
}

/**
 * Inline panel (not a modal) with a few choices for one move: Ace 1 · 11 · out, 4 forward · back,
 * the card a Joker stands for, into home or not, or the next step of a 7. The labels come resolved
 * from the caller; `title` (optional) says what is asked, e.g. how many steps of the 7 are left.
 */
@Component({
  selector: 'okr-kringdog-move-chooser',
  standalone: true,
  imports: [IonButton],
  template: `
    <div class="mc">
      @if (title()) {
        <div class="mc-title">{{ title() }}</div>
      }
      <div class="mc-grid">
        @for (o of options(); track $index) {
          <ion-button fill="outline" (click)="chosen.emit(o.value)">{{ o.label }}</ion-button>
        }
      </div>
    </div>
  `,
  styles: [`
    :host { display: block; width: 100%; max-width: 420px; }
    .mc { padding: 8px; border-radius: 12px; background: var(--ion-background-color, #fff); box-shadow: 0 2px 10px rgba(0, 0, 0, 0.35); }
    .mc-title { font-weight: 600; text-align: center; margin-bottom: 6px; }
    .mc-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(80px, 1fr)); gap: 2px; }
    .mc-grid ion-button { margin: 0; }
  `],
})
export class KringDogMoveChooser {
  public readonly options = input<KringDogChoice[]>([]);
  public readonly title = input('');
  public readonly chosen = output<unknown>();
}
