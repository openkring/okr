import { Component, computed, inject, input } from '@angular/core';
import { IonAvatar, IonItem, IonLabel } from '@ionic/angular';

import { ImgDirective } from '@okr/shared-ui';
import { ColorsIonic, getCategoryStringField } from '@okr/shared-categories';
import { ColorIonic } from '@okr/shared-models';

import { AvatarService } from '@okr/avatar-data-access';
import { AbsenceIcon } from '@okr/relationship-absence-ui';

@Component({
  selector: 'okr-avatar-label',
  standalone: true,
  imports: [
    ImgDirective, IonItem, IonAvatar, IonLabel, AbsenceIcon
  ],
  template: `
  <ion-item lines="none" [color]="colorName()">
    <ion-avatar slot="start">
      <img okrImg [src]="url()" [alt]="alt()" />
    </ion-avatar>
    <ion-label>{{label()}}@if (absentKey(); as personKey) {<okr-absence-icon [personKey]="personKey" />}</ion-label>
  </ion-item>
  `,
})
export class AvatarLabel {
  private readonly avatarService = inject(AvatarService);

  // inputs
  public label = input('');
  public color = input<ColorIonic>(ColorIonic.Light);
  public alt = input('Avatar Logo');
  public key = input.required<string>();    // modelType.modelKey, e.g. 15.1123123asdf
  /** the person whose absence is shown; only needed when `key` is an image of its own and names no person */
  public personKey = input<string>();
  /** false: no absence icon after the name, e.g. in records of the past */
  public showAbsence = input<boolean>(true);

  // computed
  protected colorName = computed(() => getCategoryStringField(ColorsIonic, this.color(), 'name') );
  public url = computed(() => this.avatarService.getAvatarUrl(this.key(), this.getDefaultIcon()));

  /** the person to look up, undefined for anything but a person */
  protected absentKey = computed(() => {
    if (!this.showAbsence()) return undefined;
    const [modelType, key] = this.key().split('.');
    return this.personKey() ?? (modelType === 'person' ? key : undefined);
  });

  private getDefaultIcon(): string {
    const [modelType, key] = this.key().split('.');
    switch (modelType) {
      case 'person':
      case 'org':
      case 'resource':
        return modelType;
      default:
        return 'other';
    }
  }
}

