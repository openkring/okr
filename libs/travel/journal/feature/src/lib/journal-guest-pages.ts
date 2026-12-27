import { Component, input, output } from '@angular/core';

import { GuestPageCard } from '@okr/travel-journal-data-access';

/**
 * «Mehr zur Reise» below the footprints of the guest page (spec 1.243): one card per internal page, like the cards of
 * the footprints but without a date. Its own component because the page's styles are at the size limit of the
 * production build. Colours come from the page.
 */
@Component({
  selector: 'okr-journal-guest-pages',
  styles: [`
    :host { display: block; margin-top: 24px; margin-bottom: 24px; }
    h2 { margin: 0 0 8px; font-size: 1.15rem; font-weight: 600; color: var(--site-brand); }
    .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 16px; }
    button { display: flex; flex-direction: column; min-width: 0; margin: 0; padding: 0; overflow: hidden; background: var(--site-surface);
      border: 1px solid var(--site-line); border-radius: var(--site-radius); color: var(--site-ink); font: inherit; text-align: left; cursor: pointer; }
    button:hover { border-color: var(--site-accent); }
    button:focus-visible { outline: 3px solid var(--site-accent); outline-offset: 2px; }
    .photo { display: block; width: 100%; aspect-ratio: 16 / 9; background: var(--site-line); }
    img { display: block; width: 100%; height: 100%; object-fit: cover; }
    .name { padding: 10px 12px 12px; font-weight: 600; overflow-wrap: anywhere; }
  `],
  template: `
    <h2>{{ title() }}</h2>
    <div class="cards">
      @for (page of pages(); track page.key) {
        <button type="button" (click)="opened.emit(page.key)">
          <span class="photo">@if (page.image; as image) { <img [src]="image" alt="" loading="lazy" /> }</span>
          <span class="name">{{ page.title }}</span>
        </button>
      }
    </div>
  `,
})
export class JournalGuestPages {
  public readonly title = input.required<string>();
  public readonly pages = input.required<GuestPageCard[]>();
  /** the key of the page to open */
  public readonly opened = output<string>();
}
