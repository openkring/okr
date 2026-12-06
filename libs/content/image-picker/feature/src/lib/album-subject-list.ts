import { Component, computed, inject, input, output } from '@angular/core';
import { IonAvatar, IonItem, IonLabel, IonList } from '@ionic/angular';

import { AvatarPipe } from '@okr/avatar-ui';
import { subjectImageConfig } from '@okr/content-image-picker-util';
import { ImageConfig } from '@okr/shared-models';
import { EmptyList, ImgDirective } from '@okr/shared-ui';
import { getFullName } from '@okr/shared-util-core';

import { ImageAlbumStore } from './image-album.store';

interface Subject {
  okey: string;
  name: string;
}

/** The Person and Logo tabs of the album: a searchable list of avatars; a tap picks the subject. */
@Component({
  selector: 'okr-album-subject-list',
  standalone: true,
  imports: [IonList, IonItem, IonAvatar, IonLabel, AvatarPipe, EmptyList, ImgDirective],
  template: `
    @if (subjects().length === 0) {
      <okr-empty-list [message]="store.i18n.album_empty()" />
    } @else {
      <ion-list lines="full">
        @for (subject of subjects(); track subject.okey) {
          <ion-item button (click)="pick(subject)">
            <ion-avatar slot="start"><img okrImg src="{{ modelType() + '.' + subject.okey | avatar }}" alt="" /></ion-avatar>
            <ion-label>{{ subject.name }}</ion-label>
          </ion-item>
        }
      </ion-list>
    }
  `,
})
export class AlbumSubjectList {
  protected readonly store = inject(ImageAlbumStore);

  public readonly modelType = input.required<'person' | 'org'>();
  public readonly picked = output<ImageConfig[]>();

  protected readonly subjects = computed((): Subject[] =>
    this.modelType() === 'person'
      ? this.store.persons().map((p) => ({ okey: p.okey, name: getFullName(p.firstName, p.lastName) }))
      : this.store.orgs().map((o) => ({ okey: o.okey, name: o.name })));

  protected pick(subject: Subject): void {
    this.picked.emit([subjectImageConfig(this.modelType(), subject.okey, subject.name)]);
  }
}
