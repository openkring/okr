import { Component, computed, input, model, output } from '@angular/core';
import { IonCard, IonCardContent } from '@ionic/angular';

import { Avatars } from '@okr/avatar-ui';
import { AvatarInfo } from '@okr/shared-models';
import { Checkbox, CheckboxI18n } from '@okr/shared-ui';

import { CongratsI18n } from '@okr/social-congrats-util';

export interface CongratsAccess {
  persons: AvatarInfo[];
  everyone: boolean;
}

/** Who may see a card besides its owner: chosen people, or everyone in the app. */
@Component({
  selector: 'okr-congrats-access-form',
  standalone: true,
  imports: [Avatars, Checkbox, IonCard, IonCardContent],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px; } }`],
  template: `
    <form novalidate>
      <okr-avatars name="sharedWith" [title]="i18n().access_persons()" [avatars]="formData().persons" (avatarsChange)="onChange({ persons: $event })"
        [readOnly]="false" [sortable]="false" (selectClicked)="personSelect.emit()" />
      <ion-card>
        <ion-card-content class="ion-no-padding">
          <okr-checkbox [i18n]="everyoneI18n()" [checked]="formData().everyone" (checkedChange)="onChange({ everyone: $event })"
            [toggle]="true" [showHelper]="true" [readOnly]="false" />
        </ion-card-content>
      </ion-card>
    </form>
  `,
})
export class CongratsAccessForm {
  public readonly i18n = input.required<CongratsI18n>();
  public readonly formData = model.required<CongratsAccess>();

  public readonly dirty = output<boolean>();
  public readonly personSelect = output<void>();

  protected readonly everyoneI18n = computed(() => ({
    name: 'everyone', label: this.i18n().access_everyone(), helper: this.i18n().access_everyone_helper(),
  } as CheckboxI18n));

  protected onChange(change: Partial<CongratsAccess>): void {
    this.dirty.emit(true);
    this.formData.update(data => ({ ...data, ...change }));
  }
}
