import { Component, input, output } from '@angular/core';

/**
 * The card that tells a guest what the authors see, at the lower edge of the guest page (`slot="fixed"` of its content).
 * Its own component because the page's styles are at the size limit of the production build. Colours come from the page.
 */
@Component({
  selector: 'okr-journal-guest-notice',
  host: { role: 'note', '[class.over-map]': 'overMap()' },
  styles: [`
    :host { left: 12px; right: 12px; bottom: calc(12px + var(--ion-safe-area-bottom, 0px)); max-width: 560px; margin: 0 auto;
      display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px 16px; padding: 12px 14px;
      background: var(--site-surface); color: var(--site-ink); border: 1px solid var(--site-line); border-radius: var(--site-radius);
      box-shadow: 0 4px 16px rgba(0, 0, 0, .3); font-family: var(--site-font); font-size: .9rem; line-height: 1.4; }
    /*
     * above the map's controls: the expand button ends 50px above the map's lower edge, the caption about 44px, and in the
     * full layout the padding of the hidden list keeps the map 40px above the page's edge (caption then about 84px)
     */
    :host(.over-map) { bottom: calc(96px + var(--ion-safe-area-bottom, 0px)); }
    p { flex: 1 1 260px; margin: 0; }
    button { min-height: 40px; padding: 6px 16px; border: 0; border-radius: 999px; background: var(--site-accent); color: #fff;
      font: inherit; font-weight: 500; cursor: pointer; }
    button:focus-visible { outline: 3px solid var(--site-accent); outline-offset: 2px; }
  `],
  template: `
    <p>{{ text() }}</p>
    <button type="button" (click)="closed.emit()">{{ closeLabel() }}</button>
  `,
})
export class JournalGuestNotice {
  public readonly text = input.required<string>();
  public readonly closeLabel = input.required<string>();
  /** A map reaches down to the lower edge of the page. */
  public readonly overMap = input(false);
  public readonly closed = output<void>();
}
