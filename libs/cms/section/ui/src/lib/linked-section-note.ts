import { Component, input } from '@angular/core';

/**
 * The warning above a section editor: the section is also shown on other pages, so a change applies there too
 * (spec 1.203 §5.7). Renders nothing for an empty text. Put it first in the editor's content.
 */
@Component({
  selector: 'okr-linked-section-note',
  standalone: true,
  styles: [`
    .note { margin: 0; padding: 8px 16px; font-size: 0.9rem; background: var(--ion-color-warning); color: var(--ion-color-warning-contrast); }
  `],
  template: `
    @if (text()) {
      <p class="note" role="status">{{ text() }}</p>
    }
  `,
})
export class LinkedSectionNote {
  public readonly text = input<string>('');
}
