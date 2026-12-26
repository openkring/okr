import { Component, computed, inject, input, output } from '@angular/core';
import { IonCheckbox, IonIcon } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { DeliveryChannel, NOTIFICATION_CHANNELS, NOTIFICATION_SOURCES, NotificationSettings, NotificationSource } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { HelperVisibility } from '@okr/shared-util-angular';
import { coerceBoolean, withNotificationChannel } from '@okr/shared-util-core';

import {
  NOTIFICATION_CHANNEL_I18N_KEYS, NOTIFICATION_EXPLANATION_I18N_KEYS, NOTIFICATION_SETTINGS_I18N_KEYS, NOTIFICATION_SOURCE_I18N_KEYS,
} from './notification-settings-i18n';

/** Column order; the stored order (post, email, chat) is the canonical one of NOTIFICATION_CHANNELS. */
const COLUMNS: readonly DeliveryChannel[] = [DeliveryChannel.Chat, DeliveryChannel.Email, DeliveryChannel.Post];

/**
 * How a member is notified, one row per source and one column per channel (spec 1.241 §10).
 *
 * Every switch emits the whole map with that one source replaced. An empty list means off. Clearing the
 * last channel of `invoice` is not blocked, or it could never be swapped for another one: the owning
 * form reports it (notificationSettingsValidations) in the okr-error-note below this table.
 */
@Component({
  selector: 'okr-notification-settings',
  standalone: true,
  imports: [SvgIconPipe, IonCheckbox, IonIcon],
  styles: [`
    /* Its own scroll area: ion-card and ion-accordion clip their content, so a head that sticks to the page would not stick there. */
    .scroller { max-height: 60vh; overflow-y: auto; }
    table { width: 100%; table-layout: fixed; border-collapse: separate; border-spacing: 0; }
    th, td { padding: 4px 0; border-bottom: 1px solid var(--ion-color-light-shade); }
    thead th, thead td {
      position: sticky; top: 0; z-index: 1; vertical-align: bottom;
      background: var(--ion-card-background, var(--ion-item-background, var(--ion-background-color, #fff)));
    }
    .channel { width: 60px; text-align: center; font-size: 0.8rem; overflow-wrap: break-word; }
    .source { text-align: start; font-weight: normal; color: var(--ion-text-color, #000); padding-inline: 16px 8px; overflow-wrap: break-word; }
    /* the grey of Ionic's own secondary text; the medium colour of an app does not change in dark mode */
    .explanation { display: block; font-size: 0.8rem; color: var(--ion-color-step-600, var(--ion-text-color-step-400, #666)); }
    .cell { position: relative; text-align: center; }
    ion-checkbox { padding: 10px; }
    ion-icon { font-size: 1.4rem; vertical-align: middle; }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  `],
  template: `
    <div class="scroller">
      <table [attr.aria-label]="i18n.title()">
        <thead>
          <tr>
            <td></td>
            @for (column of columns(); track column) {
              <th scope="col" class="channel">{{ channelLabels[column]() }}</th>
            }
          </tr>
        </thead>
        <tbody>
          @for (row of rows(); track row.source) {
            <tr>
              <!-- named by the label alone, or a screen reader repeats the explanation for every cell; it stays readable in the table -->
              <th scope="row" class="source" [attr.aria-labelledby]="row.labelId">
                <span [id]="row.labelId">{{ row.label }}</span>
                @if (shouldShowHelper()) {
                  <span class="explanation">{{ row.explanation }}</span>
                }
              </th>
              <!-- tracked by the aria-label too: ion-checkbox reads it only once, before the texts are loaded -->
              @for (cell of row.cells; track cell.channel + cell.ariaLabel) {
                <td class="cell">
                  @if (cell.isOffered) {
                    @if (isReadOnly()) {
                      <ion-icon aria-hidden="true" [color]="cell.isOn ? 'secondary' : 'medium'" src="{{ (cell.isOn ? 'checkbox-circle' : 'radio-button-off') | svgIcon }}" />
                      <span class="sr-only">{{ cell.isOn ? i18n.on() : i18n.off() }}</span>
                    } @else {
                      <ion-checkbox color="secondary"
                        [checked]="cell.isOn"
                        (ionChange)="onToggle(row.source, cell.channel, $event.detail.checked)"
                        [name]="row.source + '-' + cell.channel"
                        [attr.aria-label]="cell.ariaLabel"
                      />
                    }
                  }
                </td>
              }
            </tr>
          }
        </tbody>
      </table>
    </div>
  `,
})
export class NotificationSettingsTable {
  private static instances = 0;
  /** unique per instance: Ionic keeps the page below a modal in the DOM */
  private readonly idPrefix = `notification-source-${NotificationSettingsTable.instances++}`;

  private readonly i18nService = inject(I18nService);
  private readonly helperVisibility = inject(HelperVisibility);

  // inputs
  /**
   * The full map. The owner seeds it once with notificationSettingsOf and then keeps the emitted map as it is:
   * deriving it again would refill an empty `invoice` while its boxes stay unticked.
   */
  public readonly value = input.required<NotificationSettings>();
  public readonly sources = input<readonly NotificationSource[]>(NOTIFICATION_SOURCES);
  public readonly readOnly = input<boolean>(true);
  /** false hides the explanations; the user's «Hilfetexte anzeigen» setting hides them as well */
  public readonly showHelper = input(true);

  // outputs
  /** the whole map, one source replaced */
  public readonly valueChange = output<NotificationSettings>();

  protected readonly i18n = this.i18nService.translateAll(NOTIFICATION_SETTINGS_I18N_KEYS);
  protected readonly channelLabels = this.i18nService.translateAll(NOTIFICATION_CHANNEL_I18N_KEYS);
  private readonly sourceLabels = this.i18nService.translateAll(NOTIFICATION_SOURCE_I18N_KEYS);
  private readonly explanations = this.i18nService.translateAll(NOTIFICATION_EXPLANATION_I18N_KEYS);

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly shouldShowHelper = computed(() => this.helperVisibility.showHelpers() && coerceBoolean(this.showHelper()));

  /** only the channels that a shown source offers */
  protected readonly columns = computed(() =>
    COLUMNS.filter((channel) => this.sources().some((source) => NOTIFICATION_CHANNELS[source].includes(channel))));

  protected readonly rows = computed(() => this.sources().map((source) => {
    const label = this.sourceLabels[source]();
    return {
      source,
      label,
      explanation: this.explanations[source](),
      labelId: `${this.idPrefix}-${source}`,
      cells: this.columns().map((channel) => ({
        channel,
        isOffered: NOTIFICATION_CHANNELS[source].includes(channel),
        isOn: this.value()[source]?.includes(channel) ?? false,
        ariaLabel: `${label}: ${this.channelLabels[channel]()}`,
      })),
    };
  }));

  protected onToggle(source: NotificationSource, channel: DeliveryChannel, isOn: boolean): void {
    this.valueChange.emit(withNotificationChannel(this.value(), source, channel, isOn));
  }
}
