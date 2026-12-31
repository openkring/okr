import { Component, computed, input, output } from '@angular/core';
import { IonAvatar, IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonIcon, IonItem, IonLabel, IonNote } from '@ionic/angular';

import { ImgDirective } from '@okr/shared-ui';
import { ColorsIonic } from '@okr/shared-categories';
import { AvatarInfo, ColorIonic } from '@okr/shared-models';
import { CategoryPlainNamePipe, SvgIconPipe } from '@okr/shared-pipes';
import { coerceBoolean } from '@okr/shared-util-core';

import { AbsenceIcon } from '@okr/relationship-absence-ui';

import { AvatarPipe } from './avatar.pipe';

@Component({
  selector: 'okr-avatar-select',
  standalone: true,
  imports: [
    ImgDirective, CategoryPlainNamePipe, AvatarPipe, SvgIconPipe, AbsenceIcon,
    IonItem, IonAvatar, IonLabel, IonButton,
    IonCard, IonCardHeader, IonCardContent, IonCardTitle, IonNote, IonIcon
  ],
  styles: [`
    /* only as wide as the name, so the absence icon follows it directly */
    ion-label.name { flex: 0 1 auto; }
  `],
  template: `
  <ion-card>
    <ion-card-header>
      <ion-card-title>{{ title() }}</ion-card-title>
    </ion-card-header>
    <ion-card-content>
      <ion-item lines="none" [color]="color() | categoryPlainName:colorsIonic">
        @if(clearable() && avatar()) {
          <ion-icon src="{{'cancel' | svgIcon}}" slot="start" (click)="clearClicked.emit()"/>
        }
        @if(avatar(); as avatar) {
          <ion-avatar slot="start">
            <img okrImg src="{{ avatarKey() | avatar }}" alt="Avatar icon" />
          </ion-avatar>
          <ion-label class="name">{{fullName()}}</ion-label>
          @if(showAbsence() && avatar.modelType === 'person') {
            <okr-absence-icon [personKey]="avatar.key" />
          }
        }
        @if(!isReadOnly()) {
            <ion-button slot="end" fill="clear" (click)="selectClicked.emit()">{{ selectLabel() }}</ion-button>
        }
      </ion-item>
      <ion-item lines="none">
        <ion-note>{{ note() }}</ion-note>
      </ion-item>
    </ion-card-content>
  </ion-card>
  `,
})
export class AvatarSelect {
  // inputs
  public avatar = input<AvatarInfo | undefined>();    // if undefined, no avatar is shown
  public name = input.required<string>();
  public color = input<ColorIonic>(ColorIonic.White);
  public selectLabel = input<string>('select');
  public title = input<string>('title');
  public note = input<string>('note');
  public readOnly = input.required<boolean>();
  protected isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  public clearable = input<boolean>(false);
  /** false: no absence icon after the name, e.g. in records of the past */
  public showAbsence = input<boolean>(true);

  // output signals
  public selectClicked = output<void>();
  public clearClicked = output<void>();  

  // derived 
  protected avatarKey = computed(() => this.avatar()?.modelType + '.' + this.avatar()?.key);
  protected fullName = computed(() => this.avatar()?.name1 + ' ' + this.avatar()?.name2);

  // passing constants to the template
  protected colorsIonic = ColorsIonic;
}
