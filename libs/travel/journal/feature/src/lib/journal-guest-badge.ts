import { Component, input } from '@angular/core';

import { GuestBadge } from '@okr/travel-journal-util';

/**
 * «Neu» or «Geändert» on a footprint of the guest page (spec 1.243): beside the title, or in the corner of a photo.
 * Fixed colours with an edge in the other one, so it is readable in both themes and on any photo. Its own component
 * because the page's styles are at the size limit of the production build.
 */
@Component({
  selector: 'okr-journal-guest-badge',
  host: { '[class.changed]': `kind() === 'changed'`, '[class.on-photo]': 'onPhoto()' },
  styles: [`
    :host { flex: none; padding: 2px 9px; border: 1px solid #fff; border-radius: 999px; background: #0b1d33; color: #fff;
      font-size: .75rem; font-weight: 600; line-height: 1.4; white-space: nowrap; }
    :host(.changed) { border-color: #0b1d33; background: #fff; color: #0b1d33; }
    :host(.on-photo) { position: absolute; right: 10px; top: 10px; }
  `],
  template: `{{ text() }}`,
})
export class JournalGuestBadge {
  public readonly kind = input.required<GuestBadge>();
  public readonly text = input.required<string>();
  /** in the top right corner of the positioned element around it */
  public readonly onPhoto = input(false);
}
