import { Component, computed, input, output, signal } from '@angular/core';
import { IonButton, IonContent, IonIcon, IonItem, IonLabel, IonList, IonPopover } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { diaryMonthNames } from '@okr/content-diary-util';

/**
 * The month next to the diary's period selector (`okr-diary-range-select`), in the same look. It
 * narrows the selected period: with a decade selected, «August» shows every August of it.
 * The button shows the short name, so both selectors fit a phone.
 */
@Component({
  selector: 'okr-diary-month-select',
  standalone: true,
  imports: [SvgIconPipe, IonButton, IonIcon, IonPopover, IonContent, IonList, IonItem, IonLabel],
  styles: [`
    .selected ion-label { font-weight: 600; }
  `],
  template: `
    <ion-button fill="clear" [attr.aria-label]="label()" (click)="present($event)">
      {{ buttonLabel() }}
      <ion-icon slot="end" src="{{ 'chevron-down' | svgIcon }}" />
    </ion-button>
    <ion-popover [isOpen]="open()" [event]="event()" (didDismiss)="open.set(false)">
      <ng-template>
        <ion-content>
          <ion-list lines="none">
            <ion-item button [detail]="false" [class.selected]="selected() === 0" (click)="select(0)">
              <ion-label>{{ allLabel() }}</ion-label>
            </ion-item>
            @for (name of names(); track $index) {
              <ion-item button [detail]="false" [class.selected]="selected() === $index + 1" (click)="select($index + 1)">
                <ion-label>{{ name }}</ion-label>
              </ion-item>
            }
          </ion-list>
        </ion-content>
      </ng-template>
    </ion-popover>
  `,
})
export class DiaryMonthSelect {
  /** 1–12; 0 = all months */
  public readonly selected = input(0);
  public readonly lang = input.required<string>();
  public readonly allLabel = input.required<string>();
  /** names the selector: shown on the button while no month is selected */
  public readonly label = input.required<string>();

  public readonly selectedChange = output<number>();

  protected readonly open = signal(false);
  protected readonly event = signal<Event | undefined>(undefined);
  protected readonly names = computed(() => diaryMonthNames(this.lang()));
  protected readonly buttonLabel = computed(() =>
    this.selected() === 0 ? this.label() : diaryMonthNames(this.lang(), 'short')[this.selected() - 1]);

  protected present(event: Event): void {
    this.event.set(event);
    this.open.set(true);
  }

  protected select(month: number): void {
    this.selectedChange.emit(month);
    this.open.set(false);
  }
}
