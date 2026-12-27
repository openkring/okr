import { Component, computed, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import { IonCol, IonGrid, IonIcon, IonItem, IonLabel, IonRow, IonToolbar, ModalController } from '@ionic/angular';

import { ColorsIonic } from '@okr/shared-categories';

import { AvatarInfo, CategoryListModel, ColorIonic, UserModel } from '@okr/shared-models';
import { CategoryPlainNamePipe, SvgIconPipe } from '@okr/shared-pipes';
import { AppNavigationService, dismissOverlay, navigateByUrl } from '@okr/shared-util-angular';

import { OkrAvatar } from './avatar';

@Component({
  selector: 'okr-relationship-toolbar',
  standalone: true,
  imports: [
    CategoryPlainNamePipe, SvgIconPipe,
    OkrAvatar,
    IonToolbar, IonItem, IonGrid, IonRow, IonCol, IonLabel, IonIcon
  ],
  template: `
  <ion-toolbar [color]="color() | categoryPlainName:colorsIonic">
    <ion-grid>
      <ion-row class="ion-align-items-center ion-justify-content-center">
        <ion-col size="12">
          <ion-item lines="none" class="title" [color]="color() | categoryPlainName:colorsIonic">
            <ion-label>{{ relDesc1() }}</ion-label>
          </ion-item>
        </ion-col>
      </ion-row>
      <ion-row>
        <ion-col size="5" class="ion-align-items-center ion-justify-content-center">
          <ion-item lines="none" (click)="goto(subjectUrl())" [color]="color() | categoryPlainName:colorsIonic" class="ion-align-items-center ion-justify-content-center">
            <okr-avatar [avatarInfo]="subjectAvatar()" [types]="types()" [defaultIcon]="subDefaultIcon()" [currentUser]="currentUser()"  class="ion-align-items-center ion-justify-content-center"/>
          </ion-item>
        </ion-col>
        <ion-col size="2" class="ion-align-items-center ion-justify-content-center">
          <ion-item lines="none" [color]="color() | categoryPlainName:colorsIonic">
            <ion-label class="ion-hide-sm-down">{{ relDesc2() }}</ion-label>
            <ion-icon class="ion-hide-sm-up rel-arrow" src="{{ 'arrow-forward' | svgIcon }}" />
          </ion-item>
        </ion-col>
        <ion-col size="5" class="ion-align-items-center ion-justify-content-center">
          <ion-item lines="none" (click)="goto(objectUrl())" [color]="color() | categoryPlainName:colorsIonic" class="ion-align-items-center ion-justify-content-center">
            <okr-avatar [avatarInfo]="objectAvatar()" [defaultIcon]="objDefaultIcon()" [currentUser]="currentUser()" />
          </ion-item>
        </ion-col>
      </ion-row>
    </ion-grid>
  </ion-toolbar>
  `,
  styles: [`
    ion-thumbnail { margin: auto; height: 100px; text-align: right; position: relative;}
    .title { margin: auto; width: 100%; text-align: center;  }
    ion-icon { font-size: 80px;   }
    .rel-arrow { font-size: 24px; margin: auto; }
    okr-avatar { width: 100%; height: 100%; }
  `]
})
export class RelationshipToolbar {
  private readonly router = inject(Router);
  private readonly modalController = inject(ModalController);
  private readonly appNavigationService = inject(AppNavigationService);

  // inputs
  public relDesc1 = input.required<string>();
  public relDesc2 = input.required<string>();
  public subjectAvatar = input.required<AvatarInfo>();
  public types = input<CategoryListModel>();
  public objectAvatar = input.required<AvatarInfo>();
  public currentUser = input.required<UserModel>();
  public color = input<ColorIonic>(ColorIonic.Primary);
  public subjectDefaultIcon = input<string>();
  public objectDefaultIcon = input<string>();
  public readOnly = input<boolean>(false);

  // passing constants to the template
  protected colorsIonic = ColorsIonic;

  // derived signals
  protected subDefaultIcon = computed(() => this.subjectDefaultIcon() ?? this.subjectAvatar().modelType);
  protected objDefaultIcon = computed(() => this.objectDefaultIcon() ?? this.objectAvatar().modelType);
  protected subjectUrl = computed(() => `/${this.subjectAvatar().modelType}/${this.subjectAvatar().key}`);
  protected objectUrl = computed(() => `/${this.objectAvatar().modelType}/${this.objectAvatar().key}`);

  protected async goto(url: string): Promise<void> {
    if (this.readOnly() === false) {
      void dismissOverlay(this.modalController, undefined, 'cancel');
      // back() returns to the page the modal was opened on
      const from = this.router.url;
      if (this.appNavigationService.getLinkHistory().at(-1) !== from) this.appNavigationService.pushLink(from);
      this.appNavigationService.pushLink(url);
      await navigateByUrl(this.router, url);
    }
  }
}
