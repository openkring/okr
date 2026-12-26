import { Component, input, output } from '@angular/core';
import { IonIcon } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';

/**
 * «Mehr zur Reise» below the footprints of the guest page (spec 1.243): one row per internal page. Its own component
 * because the page's styles are at the size limit of the production build. Colours come from the page.
 */
@Component({
  selector: 'okr-journal-guest-pages',
  imports: [IonIcon, SvgIconPipe],
  styles: [`
    :host { display: block; margin-top: 24px; margin-bottom: 24px; }
    h2 { margin: 0 0 8px; font-size: 1.15rem; font-weight: 600; color: var(--site-brand); }
    button { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; min-height: 48px; margin: 0 0 8px;
      padding: 10px 14px; background: var(--site-surface); border: 1px solid var(--site-line); border-radius: var(--site-radius);
      color: var(--site-ink); font: inherit; text-align: left; cursor: pointer; }
    button:hover { border-color: var(--site-accent); }
    button:focus-visible { outline: 3px solid var(--site-accent); outline-offset: 2px; }
    span { min-width: 0; overflow-wrap: anywhere; }
    ion-icon { flex: none; font-size: 20px; color: var(--site-ink-soft); }
  `],
  template: `
    <h2>{{ title() }}</h2>
    @for (page of pages(); track page.key) {
      <button type="button" (click)="opened.emit(page.key)">
        <span>{{ page.title }}</span><ion-icon src="{{ 'chevron-forward' | svgIcon }}" aria-hidden="true" />
      </button>
    }
  `,
})
export class JournalGuestPages {
  public readonly title = input.required<string>();
  public readonly pages = input.required<{ key: string; title: string }[]>();
  /** the key of the page to open */
  public readonly opened = output<string>();
}
