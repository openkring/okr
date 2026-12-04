import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { UhuHelperModel, UhuRatingModel } from '@okr/shared-models';
import { Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { UHU_I18N_KEYS, UhuI18n } from '@okr/social-uhu-util';
import { UhuHelperProfile } from '@okr/social-uhu-ui';

/**
 * What the profile modal dismisses with: role 'request' («Anfrage senden», no data), 'report' («Melden» of the
 * profile, no data) or 'reportRating' (data = the rating's okey).
 */
export type UhuHelperModalResult = string | undefined;

/**
 * A helper's profile in a modal (spec 1.188 §14.2): a thin host around `okr-uhu-helper-profile`.
 * Nothing is edited here; «Anfrage senden» dismisses with the role 'request', «Melden» with 'report' (profile) or
 * 'reportRating' (one rating, its key as data), and the store continues.
 * It injects `I18nService`, never the store (the store opens it with `await import()`).
 */
@Component({
  selector: 'okr-uhu-helper-profile-modal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Header, IonContent, UhuHelperProfile],
  template: `
    <okr-header [i18n]="{ title: helper().displayName }" [isModal]="true" />
    <ion-content class="ion-no-padding">
      <okr-uhu-helper-profile [helper]="helper()" [ratings]="ratings()" [i18n]="i18n" (request)="requestHelp()"
        (report)="reportProfile()" (reportRating)="reportRating($event)" />
    </ion-content>
  `,
})
export class UhuHelperProfileModal {
  private readonly modalController = inject(ModalController);
  protected readonly i18n = inject(I18nService).translateAll(UHU_I18N_KEYS) as UhuI18n;

  public readonly helper = input.required<UhuHelperModel>();
  public readonly ratings = input<UhuRatingModel[]>([]);

  protected async requestHelp(): Promise<void> {
    await dismissOverlay(this.modalController, undefined, 'request');
  }

  protected async reportProfile(): Promise<void> {
    await dismissOverlay(this.modalController, undefined, 'report');
  }

  protected async reportRating(ratingKey: string): Promise<void> {
    await dismissOverlay(this.modalController, ratingKey, 'reportRating');
  }
}
