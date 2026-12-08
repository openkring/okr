import { Component, computed, input, model, Signal } from '@angular/core';
import { IonCard, IonCardContent, IonCardHeader, IonCardSubtitle, IonCardTitle, IonCol, IonGrid, IonRow } from '@ionic/angular';

import { EventsConfig } from '@okr/shared-models';
import { Checkbox, CheckboxI18n, ErrorNote, NumberInput, NumberInputI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import { getFieldErrors, SectionErrors } from '@okr/cms-section-util';

interface EventsConfigI18n {
  event_title:                  Signal<string>;
  event_subtitle:               Signal<string>;
  event_more_label:             Signal<string>;
  event_more_placeholder:       Signal<string>;
  event_more_helper:            Signal<string>;
  event_max_label:              Signal<string>;
  event_max_placeholder:        Signal<string>;
  event_max_helper:             Signal<string>;
  event_show_past_label:        Signal<string>;
  event_show_past_helper:       Signal<string>;
  event_show_future_label:      Signal<string>;
  event_show_future_helper:     Signal<string>;
  event_show_time_label:        Signal<string>;
  event_show_time_helper:       Signal<string>;
  event_show_location_label:    Signal<string>;
  event_show_location_helper:   Signal<string>;
  event_show_newtab_label:      Signal<string>;
  event_show_newtab_helper:     Signal<string>;
}

@Component({
  selector: 'okr-events-config',
  standalone: true,
  imports: [
    TextInput, Checkbox, NumberInput, ErrorNote,
    IonCard, IonCardHeader, IonCardTitle, IonCardContent, IonGrid, IonRow, IonCol, IonCardSubtitle
],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `

    <ion-card>
      <ion-card-header>
          <ion-card-title>{{ i18n().event_title() }}</ion-card-title>
          <ion-card-subtitle>{{ i18n().event_subtitle() }}</ion-card-subtitle>
      </ion-card-header>
      <ion-card-content>
        @if(intro(); as intro) {
          @if(intro.length > 0) {
            <small><div [innerHTML]="intro"></div></small>
          }
        }

        <ion-grid>
          <ion-row>
            <ion-col size="12" [sizeMd]="colMd()">
              <okr-checkbox [i18n]="showUpcomingEventsI18n()" [checked]="showUpcomingEvents()" (checkedChange)="onFieldChange('showUpcomingEvents', $event)" [showHelper]="true" [readOnly]="readOnly()" />
            </ion-col>
            <ion-col size="12" [sizeMd]="colMd()">
              <okr-checkbox [i18n]="showPastEventsI18n()" [checked]="showPastEvents()" (checkedChange)="onFieldChange('showPastEvents', $event)" [showHelper]="true" [readOnly]="readOnly()" />
            </ion-col>
            <ion-col size="12" [sizeMd]="colMd()">
              <okr-checkbox [i18n]="showEventTimeI18n()" [checked]="showEventTime()" (checkedChange)="onFieldChange('showEventTime', $event)" [showHelper]="true" [readOnly]="readOnly()" />
            </ion-col>
            <ion-col size="12" [sizeMd]="colMd()">
              <okr-checkbox [i18n]="showEventLocationI18n()" [checked]="showEventLocation()" (checkedChange)="onFieldChange('showEventLocation', $event)" [showHelper]="true" [readOnly]="readOnly()" />
            </ion-col>
            <ion-col size="12" [sizeMd]="colMd()">
              <okr-checkbox [i18n]="openInNewTabI18n()" [checked]="openInNewTab()" (checkedChange)="onLinkTargetChange($event)" [showHelper]="true" [readOnly]="readOnly()" />
            </ion-col>
            <!-- how many, and where «mehr» leads: «Erweitert»; shown anyway while one holds an error -->
            @if (advanced() || errorsFor('maxEvents').length > 0) {
              <ion-col size="12">
                <okr-number-input [i18n]="maxEventsI18n()" [value]="maxEvents()" (valueChange)="onFieldChange('maxEvents', $event)" [readOnly]="readOnly()" />
                <okr-error-note [errors]="errorsFor('maxEvents')" />
              </ion-col>
            }
            @if (advanced() || errorsFor('moreUrl').length > 0) {
              <ion-col size="12">
                <okr-text-input [i18n]="moreUrlI18n()" [value]="moreUrl()" (valueChange)="onFieldChange('moreUrl', $event)" [readOnly]="readOnly()" />
                <okr-error-note [errors]="errorsFor('moreUrl')" />
              </ion-col>
            }
          </ion-row>
        </ion-grid>
      </ion-card-content>
    </ion-card>
  `
})
export class EventsConfiguration {
  // inputs
  public formData = model.required<EventsConfig>();
  public intro = input<string>();
  public readonly readOnly = input(true);
  public readonly i18n = input.required<EventsConfigI18n>();
  /** vest field name -> messages of the running section suite (see section.form.ts) */
  public readonly errors = input<SectionErrors>({});

  /** «Erweitert»: how many events, and the «mehr» link. The classic form shows them always; the preview editor behind its toggle. */
  public readonly advanced = input(true);
  /** one column, for the narrow panel of the preview editor */
  public readonly narrow = input(false);
  protected readonly colMd = computed(() => (this.narrow() ? '12' : '6'));

  // fields: an absent flag shows as the section draws it (events-section.ts)
  protected readonly moreUrl = computed(() => this.formData().moreUrl ?? '');
  protected readonly maxEvents = computed(() => this.formData().maxEvents ?? undefined);
  protected readonly showPastEvents = computed(() => this.formData().showPastEvents ?? false);
  protected readonly showUpcomingEvents = computed(() => this.formData().showUpcomingEvents ?? true);
  protected readonly showEventTime = computed(() => this.formData().showEventTime ?? false);
  protected readonly showEventLocation = computed(() => this.formData().showEventLocation ?? false);
  /** the website link target as a checkbox: '_blank' = new tab; absent = same tab */
  protected readonly openInNewTab = computed(() => this.formData().linkTarget === '_blank');

  protected maxEventsI18n = computed(() => ({ name: 'maxEvents', label: this.i18n().event_max_label(), placeholder: this.i18n().event_max_placeholder(), helper: this.i18n().event_max_helper() } as NumberInputI18n));

  protected moreUrlI18n = computed(() => ({
    name: 'moreUrl',
    label: this.i18n().event_more_label(),
    placeholder: this.i18n().event_more_placeholder(),
    helper: this.i18n().event_more_helper(),
  } as TextInputI18n));

  protected showPastEventsI18n = computed(() => ({
    name: 'showPastEvents',
    label: this.i18n().event_show_past_label(),
    helper: this.i18n().event_show_past_helper(),
  } as CheckboxI18n));

  protected showUpcomingEventsI18n = computed(() => ({
    name: 'showUpcomingEvents',
    label: this.i18n().event_show_future_label(),
    helper: this.i18n().event_show_future_helper(),
  } as CheckboxI18n));

  protected showEventTimeI18n = computed(() => ({
    name: 'showEventTime',
    label: this.i18n().event_show_time_label(),
    helper: this.i18n().event_show_time_helper(),
  } as CheckboxI18n));

  protected showEventLocationI18n = computed(() => ({
    name: 'showEventLocation',
    label: this.i18n().event_show_location_label(),
    helper: this.i18n().event_show_location_helper(),
  } as CheckboxI18n));

  protected openInNewTabI18n = computed(() => ({
    name: 'linkTarget',
    label: this.i18n().event_show_newtab_label(),
    helper: this.i18n().event_show_newtab_helper(),
  } as CheckboxI18n));

  protected onLinkTargetChange(newTab: boolean): void {
    this.formData.update((vm) => ({ ...vm, linkTarget: newTab ? '_blank' : '_self' }));
  }

  protected errorsFor(field: string): string[] {
    return getFieldErrors(this.errors(), field);
  }

  protected onFieldChange(fieldName: string, $event: string | boolean | number): void {
    this.formData.update((vm) => ({ ...vm, [fieldName]: $event }));
  }
}
