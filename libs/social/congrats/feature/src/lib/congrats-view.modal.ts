import { Component, computed, inject, input } from '@angular/core';
import { IonContent, IonFooter, IonItem, IonLabel, IonNote } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { CongratsModel } from '@okr/shared-models';
import { Header, Spinner } from '@okr/shared-ui';

import { CongratsCard } from '@okr/social-congrats-ui';
import { buildCardHtml, CardFile, CONGRATS_I18N_KEYS } from '@okr/social-congrats-util';

/** Shows a card in its envelope: the greeting itself, a card of the archive, or the preview of the author. */
@Component({
  selector: 'okr-congrats-view-modal',
  standalone: true,
  imports: [Header, Spinner, CongratsCard, IonContent, IonFooter, IonItem, IonLabel, IonNote],
  template: `
    <okr-header [i18n]="{ title: title() }" [isModal]="true" />
    <ion-content [scrollY]="false">
      @if (html(); as document) {
        <okr-congrats-card [html]="document" [title]="title()" />
      } @else {
        <okr-spinner />
      }
    </ion-content>
    @if (isGreeting()) {
      <ion-footer>
        <ion-item lines="none">
          <ion-label class="ion-text-wrap"><ion-note>{{ i18n.greeting_note() }}</ion-note></ion-label>
        </ion-item>
      </ion-footer>
    }
  `,
})
export class CongratsViewModal {
  protected readonly i18n = inject(I18nService).translateAll(CONGRATS_I18N_KEYS);

  public readonly card = input.required<CongratsModel>();
  public readonly file = input<CardFile | undefined>();
  /** the first, automatic showing: the title of the card stays a surprise and a note says where to find it */
  public readonly isGreeting = input(false);

  protected readonly title = computed(() => (this.isGreeting() ? this.i18n.greeting_title() : this.card().title));
  // not before the texts are loaded: a second document would close the envelope again
  protected readonly html = computed(() => {
    const open = this.i18n.card_open();
    if (!open) return '';
    return buildCardHtml(this.card(), {
      open, from: this.i18n.card_from(), sound: this.i18n.card_sound(), picture: this.i18n.card_picture(),
    }, this.file());
  });
}
