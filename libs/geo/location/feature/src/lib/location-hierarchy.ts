import { Component, computed, inject, input, output, resource } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { firstValueFrom, map, of } from 'rxjs';
import { IonItem, IonLabel, IonList, IonListHeader, IonNote } from '@ionic/angular';

import { AvatarService } from '@okr/avatar-data-access';
import { ENV } from '@okr/shared-config';
import { LocationModel } from '@okr/shared-models';
import { ImgDirective } from '@okr/shared-ui';
import { addImgixParams } from '@okr/shared-util-core';
import { LocationService, PlaceCreditsService } from '@okr/location-data-access';
import { placeAncestors, sharedChildren } from '@okr/location-util';

/**
 * Where a shared place sits in the hierarchy: its picture with the credit line, the path from the
 * continent down to it (each step opens that place) and the places directly below it.
 * Shown inside the read-only location modal; it never edits anything.
 */
@Component({
  selector: 'okr-location-hierarchy',
  standalone: true,
  imports: [ImgDirective, IonList, IonListHeader, IonItem, IonLabel, IonNote],
  styles: [`
    .picture { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 8px 16px; }
    .picture img { width: 96px; height: 96px; object-fit: contain; }
    .credit { font-size: 0.8em; color: var(--ion-color-medium); text-align: center; }
    .path { padding: 0 16px; font-size: 0.9em; }
    .step { cursor: pointer; background: none; border: 0; padding: 0; color: var(--ion-color-primary); font: inherit; }
  `],
  template: `
    @if (pictureUrl(); as url) {
      <div class="picture">
        <img okrImg [src]="url" alt="" />
        @if (credit.hasValue() && credit.value(); as c) {
          <span class="credit">{{ c.author }}, <a [href]="c.licenceUrl" target="_blank" rel="noopener noreferrer">{{ c.licence }}</a>, Wikimedia Commons</span>
        }
      </div>
    }
    @if (ancestors.hasValue() && ancestors.value().length) {
      <nav class="path" [attr.aria-label]="i18n().path">
        @for (step of ancestors.value(); track step.okey) {
          <button type="button" class="step" (click)="placeSelected.emit(step)">{{ step.name }}</button> ›
        }
        <strong>{{ location().name }}</strong>
      </nav>
    }
    @if (children.hasValue() && children.value().length) {
      <ion-list lines="inset">
        <ion-list-header><ion-label>{{ i18n().children }}</ion-label></ion-list-header>
        @for (child of children.value(); track child.okey) {
          <ion-item button detail (click)="placeSelected.emit(child)">
            <ion-label>{{ child.name }}</ion-label>
          </ion-item>
        }
      </ion-list>
    }
  `
})
export class LocationHierarchy {
  private readonly env = inject(ENV);
  private readonly locationService = inject(LocationService);
  private readonly avatarService = inject(AvatarService);
  private readonly creditsService = inject(PlaceCreditsService);

  // inputs / outputs
  public location = input.required<LocationModel>();
  public i18n = input.required<{ path: string; children: string }>();
  public placeSelected = output<LocationModel>();

  // the avatar's storage path (shared places have a `system` avatar under `location.<okey>`)
  protected readonly avatar = rxResource({
    params: () => this.location().okey,
    stream: ({ params }) => params ? this.avatarService.read(`location.${params}`) : of(undefined),
  });
  protected readonly pictureUrl = computed(() => {
    const path = this.avatar.hasValue() ? this.avatar.value()?.storagePath : undefined;
    return path ? `${this.env.services.imgixBaseUrl}/${addImgixParams(path, 96, false)}` : '';
  });

  protected readonly credit = resource({
    params: () => (this.avatar.hasValue() ? this.avatar.value()?.storagePath : undefined) ?? '',
    loader: ({ params }) => this.creditsService.credit(params),
  });

  protected readonly ancestors = resource({
    params: () => this.location(),
    loader: ({ params }) => placeAncestors(params, k => firstValueFrom(this.locationService.read(k))),
  });

  protected readonly children = rxResource({
    params: () => this.location().okey,
    stream: ({ params }) => params ? this.locationService.listChildren(params).pipe(map(sharedChildren)) : of([] as LocationModel[]),
  });
}
