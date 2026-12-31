import { Component, computed, inject, input } from "@angular/core";
import { IonAvatar, IonItem, IonLabel } from "@ionic/angular";

import { ImgDirective } from '@okr/shared-ui';
import { AvatarInfo, CategoryListModel, UserModel } from "@okr/shared-models";
import { coerceBoolean, getFullName } from "@okr/shared-util-core";
import { AvatarService } from '@okr/avatar-data-access';
import { AbsenceIcon } from '@okr/relationship-absence-ui';

@Component({
  selector: 'okr-avatar',
  standalone: true,
  imports: [
    ImgDirective, IonAvatar, IonLabel, IonItem, AbsenceIcon
  ],
  styles: [`
    ion-avatar { margin: auto; height: 60px; width: 60px; padding: 10px; text-align: right; position: relative; }
    small { text-align: center; display: block; margin-top: 2px; }
    .horizontal { width: 100%}
  `],
  template: `
    @if (layout() === 'vertical') {
      @if (avatarUrl(); as url) {
          <ion-avatar>
            <img okrImg [src]="url" alt="Avatar of {{ name() }}" />
          </ion-avatar>
        }

        @if (shouldShowName()) {
          <ion-label class="ion-align-items-center ion-justify-content-center">
            <small>{{ name() }}@if (absentKey(); as personKey) {<okr-absence-icon [personKey]="personKey" />}</small>
          </ion-label>
        }
    } @else { <!-- horizontal -->
      <ion-item lines="none" class="horizontal">
        @if (avatarUrl(); as url) {
          <ion-avatar>
            <img okrImg [src]="url" alt="Avatar of {{ name() }}" />
          </ion-avatar>
        }

        @if (shouldShowName()) {
          <ion-label class="horizontal">
            {{ name() }}@if (absentKey(); as personKey) {<okr-absence-icon [personKey]="personKey" />}
          </ion-label>
        }
      </ion-item>
    }
  `
})
export class OkrAvatar {
  private readonly avatarService = inject(AvatarService);

  // inputs
  public avatarInfo = input.required<AvatarInfo>();
  public currentUser = input.required<UserModel>();
  public showName = input(true);
  public types = input<CategoryListModel>();
  public defaultIcon = input<string>('other');
  public layout = input<'vertical' | 'horizontal'>('vertical');
  /** false: no absence icon after the name, e.g. in records of the past */
  public showAbsence = input<boolean>(true);

  // computed
  protected shouldShowName = computed(() => coerceBoolean(this.showName()));
  protected avatarKey = computed(() => `${this.avatarInfo()?.modelType}.${this.avatarInfo()?.key}`);
  protected name = computed(() => getFullName(this.avatarInfo()?.name1, this.avatarInfo()?.name2, this.currentUser()?.nameDisplay));
  protected modelType = computed(() => this.avatarInfo()?.modelType);
  /** the person to look up, undefined for anything but a person */
  protected absentKey = computed(() => this.showAbsence() && this.modelType() === 'person' ? this.avatarInfo().key : undefined);

  // we need to inject AvatarService here to avoid cyclic dependency issues
  public avatarUrl = computed(() => {
    return this.avatarService.getAvatarUrl(this.avatarKey(), this.defaultIcon(), 60);
  });
}

