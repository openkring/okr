import { Component, input, output } from '@angular/core';
import { IonIcon } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';

/** «Alle Fotos (n)» above the footprints of the guest page (spec 1.243). Colours come from the page. */
@Component({
  selector: 'okr-journal-guest-album-button',
  imports: [IonIcon, SvgIconPipe],
  styles: [`
    button { display: inline-flex; align-items: center; gap: 8px; padding: 6px 14px; border: 1px solid var(--site-line); border-radius: 999px;
      background: var(--site-surface); color: var(--site-ink); font: inherit; font-size: .9rem; cursor: pointer; }
    button:hover { border-color: var(--site-accent); }
    button:focus-visible { outline: 3px solid var(--site-accent); outline-offset: 2px; }
    ion-icon { flex: none; font-size: 18px; }
  `],
  template: `
    <button type="button" (click)="opened.emit()"><ion-icon src="{{ 'images' | svgIcon }}" aria-hidden="true" />{{ text() }}</button>
  `,
})
export class JournalGuestAlbumButton {
  public readonly text = input.required<string>();
  public readonly opened = output<void>();
}
