import { Component, input } from '@angular/core';
import { IonItem } from '@ionic/angular';

import type { MailEventLine } from '@okr/shared-util-core';

/**
 * An Anmeldung block in the canvas of a mail: its text, its event and the button that each reader's mail links to their own answer
 * page. The button leads nowhere here. In an `ion-item`, as the texts around it.
 */
@Component({
  selector: 'okr-mail-registration',
  standalone: true,
  imports: [IonItem],
  styles: [`
    /* the padding of the other blocks */
    :host { display: block; padding: 5px; }
    .registration { width: 100%; min-width: 0; }
    p { margin: 0 0 4px; overflow-wrap: anywhere; }
    .place { opacity: 0.75; }
    .button { display: inline-block; margin-top: 4px; padding: 8px 16px; border-radius: 4px; background: var(--ion-color-primary); color: var(--ion-color-primary-contrast); font-weight: 600; }
  `],
  template: `
    <ion-item lines="none" class="ion-no-padding">
      <div class="registration">
        @if (text()) { <p>{{ text() }}</p> }
        <p>{{ line().date }}@if (line().time) { {{ line().time }}} · <strong>{{ line().title }}</strong>@if (line().place) {<br /><span class="place">{{ line().place }}</span>}</p>
        <span class="button" aria-hidden="true">{{ button() }}</span>
      </div>
    </ion-item>
  `,
})
export class MailRegistration {
  public readonly text = input('');
  public readonly line = input.required<MailEventLine>();
  public readonly button = input.required<string>();
}
