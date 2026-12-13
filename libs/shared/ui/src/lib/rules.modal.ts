import { Component, computed, input } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { Header } from './header';

/** One rule paragraph; a short lead-in before the first colon ("Ziel: …") is shown in bold. */
interface RuleParagraph {
  lead: string;
  text: string;
}

/** A lead-in longer than this is part of the sentence, not a heading. */
const MAX_LEAD = 30;

/**
 * Read-only modal with the rules of a game (Spielregeln), opened from the (i) button in a game's
 * header (`<okr-header [infoTitle]="…" (infoClicked)="…" />`). Shows translated text only; there is
 * nothing to edit or save, so it has no form and no change-confirmation.
 *
 * `rules` is one string per paragraph; a single string is split at its line breaks.
 */
@Component({
  selector: 'okr-rules-modal',
  standalone: true,
  imports: [Header, IonContent],
  template: `
    <okr-header [i18n]="{ title: title() }" [isModal]="true" />
    <ion-content class="ion-padding">
      <div class="rules">
        @for (rule of paragraphs(); track $index) {
          <p>
            @if (rule.lead) { <strong>{{ rule.lead }}:</strong> }
            {{ rule.text }}
          </p>
        }
      </div>
    </ion-content>
  `,
  styles: [`
    .rules { max-width: 40rem; margin-inline: auto; }
    .rules p { margin: 0 0 0.8rem; line-height: 1.45; }
  `],
})
export class RulesModal {
  public readonly title = input.required<string>();
  public readonly rules = input.required<string | string[]>();

  protected readonly paragraphs = computed<RuleParagraph[]>(() =>
    splitRules(this.rules()).map(line => {
      const colon = line.indexOf(': ');
      return colon > 0 && colon <= MAX_LEAD
        ? { lead: line.slice(0, colon), text: line.slice(colon + 2) }
        : { lead: '', text: line };
    }),
  );
}

/** One paragraph per array entry or per line; blank entries are dropped. */
export function splitRules(rules: string | string[]): string[] {
  const lines = Array.isArray(rules) ? rules : rules.split('\n');
  return lines.map(line => line.trim()).filter(line => line.length > 0);
}

/** Opens the rules modal of a game; resolves when it is closed again (e.g. to resume a paused clock). */
export async function openRulesModal(modalController: ModalController, title: string, rules: string | string[]): Promise<void> {
  const modal = await modalController.create({
    component: RulesModal,
    componentProps: { title, rules },
  });
  await modal.present();
  await modal.onDidDismiss();
}
