import { Component, computed, inject, input, output } from '@angular/core';
import { IonButton, IonCard, IonCardContent, IonIcon, IonSpinner } from '@ionic/angular';

import { CalendarModel } from '@okr/shared-models';
import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { fill, prettyFormatDateTime } from '@okr/shared-util-core';
import {
  EXTERNAL_CALENDAR_ERROR_KEYS, externalCalendarErrorCodeOfKey, externalCalendarHost, type ExternalCalendarI18n,
} from '@okr/calendar-calevent-util';

/**
 * Banner above the event list of a subscribed calendar (spec 1.240 §3.3): source host, last sync, state with the
 * error text, and — for those who may manage the subscription — «Jetzt aktualisieren» and «Abo beenden». The parent
 * runs both actions through the callables; this component only shows and emits.
 */
@Component({
  selector: 'okr-external-calendar-banner',
  standalone: true,
  imports: [SvgIconPipe, IonCard, IonCardContent, IonIcon, IonButton, IonSpinner],
  styles: [`
    ion-card { margin: 8px; }
    ion-card.error { border-left: 4px solid var(--ion-color-danger); }
    .head { display: flex; align-items: center; gap: 8px; font-weight: 600; margin: 0 0 4px; }
    .head ion-icon { font-size: 20px; flex: 0 0 auto; }
    p { margin: 2px 0; }
    .state-error { color: var(--ion-color-danger); }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; align-items: center; }
  `],
  template: `
    <ion-card [class.error]="isError()">
      <ion-card-content>
        <p class="head">
          <ion-icon src="{{ 'sync' | svgIcon }}" />
          {{ i18n().banner_title() }}
        </p>
        @if (host(); as host) {
          <p>{{ sourceLabel() }}</p>
        }
        <p>{{ syncedLabel() }}</p>
        @if (isError()) {
          <p class="state-error">{{ i18n().banner_error() }} {{ errorText() }}</p>
        } @else if (calendar().sourceState === 'ok') {
          <p>{{ i18n().banner_ok() }}</p>
        }
        @if (canManage()) {
          <div class="actions">
            <ion-button size="small" fill="outline" [disabled]="busy()" (click)="refresh.emit()">
              <ion-icon slot="start" src="{{ 'reload' | svgIcon }}" />
              {{ i18n().refresh() }}
            </ion-button>
            <ion-button size="small" fill="outline" color="danger" [disabled]="busy()" (click)="unsubscribe.emit()">
              <ion-icon slot="start" src="{{ 'cancel' | svgIcon }}" />
              {{ i18n().unsubscribe() }}
            </ion-button>
            @if (busy()) {
              <ion-spinner name="dots" />
            }
          </div>
        }
      </ion-card-content>
    </ion-card>
  `,
})
export class ExternalCalendarBanner {
  // error texts are keys stored on the calendar (sourceError): resolved here, the parent only passes its i18n
  private readonly errorTexts = inject(I18nService).translateAll(EXTERNAL_CALENDAR_ERROR_KEYS);

  // inputs
  public readonly calendar = input.required<CalendarModel>();
  public readonly i18n = input.required<ExternalCalendarI18n>();
  /** Mirrors the server's `mayManageExternalCalendar`: everybody else sees the state only. */
  public readonly canManage = input(false);
  /** A refresh or unsubscribe is running. */
  public readonly busy = input(false);

  // outputs
  public readonly refresh = output<void>();
  public readonly unsubscribe = output<void>();

  protected readonly host = computed(() => externalCalendarHost(this.calendar().sourceUrl));
  protected readonly sourceLabel = computed(() => fill(this.i18n().banner_source(), { host: this.host() }));
  protected readonly syncedLabel = computed(() => {
    const synced = prettyFormatDateTime(this.calendar().sourceSyncedAt);
    return synced ? fill(this.i18n().banner_synced(), { date: synced }) : this.i18n().banner_never();
  });
  protected readonly isError = computed(() => this.calendar().sourceState === 'error');
  protected readonly errorText = computed(() => {
    const code = externalCalendarErrorCodeOfKey(this.calendar().sourceError);
    return code ? this.errorTexts[code]() : '';
  });
}
