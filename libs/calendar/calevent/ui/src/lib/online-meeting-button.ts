import { Component, computed, input, output } from '@angular/core';
import { IonButton, IonIcon } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { fill, OnlineMeetingWindow } from '@okr/shared-util-core';
import { CaleventI18n, getOnlineMeetingButtonState } from '@okr/calendar-calevent-util';

/**
 * «Online teilnehmen» (spec 1.184 §7). The parent decides whether to show it at all
 * (`getOfferedOnlineMeetingWindow`) and supplies the ticking device clock. Before the window opens the
 * button is disabled and says when it opens; the callable is the real gate.
 */
@Component({
  selector: 'okr-online-meeting-button',
  standalone: true,
  imports: [SvgIconPipe, IonButton, IonIcon],
  template: `
    <ion-button expand="block" color="primary" [disabled]="state().phase !== 'open'" (click)="join.emit()">
      <ion-icon slot="start" src="{{ 'video' | svgIcon }}" />
      {{ label() }}
    </ion-button>
  `,
})
export class OnlineMeetingButton {
  public readonly window = input.required<OnlineMeetingWindow>();
  /** StoreDateTime `yyyyMMddHHmmss` of the device clock; the parent ticks it every 30 s */
  public readonly now = input.required<string>();
  public readonly i18n = input.required<CaleventI18n>();

  public readonly join = output<void>();

  protected readonly state = computed(() => getOnlineMeetingButtonState(this.window(), this.now()));
  private opensAtLabel(): string {
    const { date, time } = this.state().opensAt;
    return date ? fill(this.i18n().online_opens_at_date(), { date, time }) : fill(this.i18n().online_opens_at(), { time });
  }

  protected readonly label = computed(() => this.state().phase === 'before'
    ? this.opensAtLabel()
    : this.i18n().online_join());
}
