import { Component, computed, inject, input, signal } from '@angular/core';
import { IonContent, IonItem, IonLabel, IonList, IonSearchbar, ModalController } from '@ionic/angular';

import { Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';

/**
 * Picker: one Cloud Function name out of a list (spec 1.199). Changes no stored record, so it is
 * header + search + list, with no change-confirmation. A tap dismisses with the name and role `confirm`.
 */
@Component({
  selector: 'okr-function-pick-modal',
  standalone: true,
  imports: [Header, IonContent, IonList, IonItem, IonLabel, IonSearchbar],
  template: `
    <okr-header [i18n]="{ title: title() }" [isModal]="true" />
    <ion-content>
      <ion-searchbar
        type="search"
        inputmode="search"
        show-clear-button="always"
        [debounce]="200"
        [placeholder]="searchPlaceholder()"
        (ionInput)="onSearch($event)" />
      <ion-list lines="none">
        @for (name of filtered(); track name) {
          <ion-item button (click)="select(name)">
            <ion-label>{{ name }}</ion-label>
          </ion-item>
        }
      </ion-list>
    </ion-content>
  `,
})
export class FunctionPickModal {
  private readonly modalController = inject(ModalController);

  public readonly names = input<string[]>([]);
  public readonly title = input('');
  public readonly searchPlaceholder = input('');

  private readonly term = signal('');
  protected readonly filtered = computed(() => {
    const t = this.term().trim().toLowerCase();
    return t ? this.names().filter(n => n.toLowerCase().includes(t)) : this.names();
  });

  protected onSearch(event: Event): void {
    this.term.set(((event as CustomEvent).detail?.value ?? '') as string);
  }

  protected async select(name: string): Promise<boolean> {
    return await dismissOverlay(this.modalController, name, 'confirm');
  }
}
