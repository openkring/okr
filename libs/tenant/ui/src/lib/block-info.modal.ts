import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { IonContent, IonItem, IonLabel, IonList } from '@ionic/angular';

import { Header } from '@okr/shared-ui';

/**
 * The (i) button of a block row in `/tenant/features`: why this block cannot be switched on or
 * off here (always on, needed by other blocks, not released for this tenant). Keeps the row
 * itself down to its name. Read-only, so it carries no `okr-change-confirmation`.
 */
@Component({
  selector: 'okr-block-info-modal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IonContent, IonItem, IonLabel, IonList, Header],
  template: `
    <okr-header [i18n]="{ title: name() }" [isModal]="true" />
    <ion-content>
      <ion-list lines="none">
        <ion-item>
          <ion-label class="ion-text-wrap">{{ intro() }}</ion-label>
        </ion-item>
        @if (holders().length > 0) {
          <ul>
            @for (holder of holders(); track holder) {
              <li>{{ holder }}</li>
            }
          </ul>
        }
        @if (outro()) {
          <ion-item>
            <ion-label class="ion-text-wrap">{{ outro() }}</ion-label>
          </ion-item>
        }
      </ion-list>
    </ion-content>
  `,
  styles: [`
    ul { margin: 0; padding-inline-start: 40px; }
    li { line-height: 1.6; }
  `],
})
export class BlockInfoModal {
  /** The block's translated name, used as the title. */
  public name = input.required<string>();
  public intro = input.required<string>();
  /** Names of the running blocks that need this one. */
  public holders = input<string[]>([]);
  public outro = input('');
}
