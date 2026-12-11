import { Component, computed, effect, inject, input, untracked } from '@angular/core';
import { IonCard, IonCardContent } from '@ionic/angular';

import { TimelineSection } from '@okr/shared-models';
import { timelineItems, withTimelineDefaults } from '@okr/cms-section-util';
import { TimelineWidget } from '@okr/cms-section-ui';
import { OptionalCardHeader, Spinner } from '@okr/shared-ui';

import { CalendarStore } from './calendar-section.store';

/**
 * A Zeitstrahl (spec 1.211): the events of the calendar named in `section.name` (labels) or the section's
 * hand-written entries (cards), oldest first, drawn by `okr-timeline-widget` in one of the looks A–D.
 * A section saved before 1.211 has only `orientation`; `withTimelineDefaults` keeps its look.
 */
@Component({
  selector: 'okr-timeline-section',
  standalone: true,
  providers: [CalendarStore],
  imports: [TimelineWidget, OptionalCardHeader, Spinner, IonCard, IonCardContent],
  styles: [`
    ion-card-content { padding: 0px; }
    ion-card { padding: 0px; margin: 0px; border: 0px; box-shadow: none !important; }
  `],
  template: `
  @if(section(); as section) {
    <ion-card>
      <okr-optional-card-header [intro]="section.intro" [introPosition]="section.introPosition" [title]="title()" [subTitle]="subTitle()" />
      <ion-card-content>
        <okr-timeline-widget [config]="config()" [items]="items()" [emptyText]="emptyText()" [listLabel]="store.i18n.timeline_list_label()" />
      </ion-card-content>
    </ion-card>
  } @else {
    <okr-spinner />
  }
`
})
export class TimelineSectionComponent {
  protected readonly store = inject(CalendarStore);

  // inputs
  public section = input<TimelineSection>();

  // derived values
  protected readonly title = computed(() => this.section()?.title);
  protected readonly subTitle = computed(() => this.section()?.subTitle);
  protected readonly config = computed(() => withTimelineDefaults(this.section()?.properties));
  /** hand-written entries need no calendar: an empty name skips the event query */
  private readonly calendarName = computed(() => this.config().source === 'entries' ? undefined : this.section()?.name);
  protected readonly items = computed(() => timelineItems(this.config(), this.store.calevents(), false));
  protected readonly emptyText = computed(() => this.config().source === 'entries' ? this.store.i18n.timeline_entries_empty() : this.store.i18n.timeline_empty());

  constructor() {
    effect(() => {
      const calendarName = this.calendarName();
      untracked(() => this.store.setConfig(calendarName, undefined, true, true));
    });
  }
}
