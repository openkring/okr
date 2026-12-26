import { Directive, ElementRef, inject, input } from '@angular/core';

/**
 * Makes a clickable element (a div with a background picture, an img) a control for the keyboard and for
 * screen readers, without changing what it looks like: it can be focused, Enter and Space click it, and
 * `okrTileControl` is its accessible name. The host keeps its own `(click)` handler and draws the focus ring.
 * With `tileEnabled` false the element stays what it is, because a click on it opens nothing.
 */
@Directive({
  selector: '[okrTileControl]',
  standalone: true,
  host: {
    '[attr.role]': "tileEnabled() ? 'button' : null",
    '[attr.tabindex]': "tileEnabled() ? '0' : null",
    '[attr.aria-label]': 'tileEnabled() ? okrTileControl() : null',
    '(keydown)': 'onKeydown($event)',
  },
})
export class TileControl {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** the accessible name */
  public readonly okrTileControl = input.required<string>();
  public readonly tileEnabled = input(true);

  protected onKeydown(event: KeyboardEvent): void {
    if (!this.tileEnabled() || (event.key !== 'Enter' && event.key !== ' ')) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // Space would scroll the page, and a presentation around the album would turn to its next slide
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) this.host.nativeElement.click();
  }
}
