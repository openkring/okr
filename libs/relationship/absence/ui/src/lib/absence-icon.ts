import { Component, computed, inject, input } from '@angular/core';

import { AbsenceService } from '@okr/relationship-absence-data-access';

import { AbsenceIconButton } from './absence-icon-button';

/**
 * Shows that a person is away; place it right after the name. A tap opens the details.
 * In an ion-item it goes inside the ion-label: the label keeps its size, and the icon wraps with a long name.
 *
 * It sits in rows of lists with thousands of persons: for somebody who is not away it is one lookup, no text is
 * loaded and nothing is rendered (`display: contents` leaves no gap either).
 */
@Component({
  selector: 'okr-absence-icon',
  standalone: true,
  imports: [AbsenceIconButton],
  styles: [`:host { display: contents; }`],
  template: `
    @if (absence(); as absence) {
      <okr-absence-icon-button [absence]="absence" />
    }
  `,
})
export class AbsenceIcon {
  private readonly absenceService = inject(AbsenceService);

  public readonly personKey = input.required<string | undefined>();
  /** StoreDate; '' = today */
  public readonly date = input<string>('');
  /** StoreDate; when set, the absences overlapping `date`..`until` count, e.g. for an event of several days; the one ending last is shown */
  public readonly until = input<string>('');

  protected readonly absence = computed(() => {
    const date = this.date();
    const until = this.until();
    if (until) return this.absenceService.absencesBetween(this.personKey(), date || this.absenceService.today(), until).at(-1); // the list is ordered by toDate
    return date ? this.absenceService.absenceOn(this.personKey(), date) : this.absenceService.current(this.personKey());
  });
}
