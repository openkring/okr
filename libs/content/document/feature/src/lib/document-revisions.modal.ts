import { Component, inject, input } from '@angular/core';
import { IonContent, IonItem, IonLabel, IonList, ModalController } from '@ionic/angular';

import { DocumentModel } from '@okr/shared-models';
import { FileNamePipe, PrettyDatePipe } from '@okr/shared-pipes';
import { Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';

import { DocumentStore } from './document.store';

@Component({
  selector: 'okr-document-revisions-modal',
  standalone: true,
  imports: [
    FileNamePipe, PrettyDatePipe,
    Header,
    IonContent, IonList, IonItem, IonLabel
  ],
  providers: [DocumentStore],
  template: `
    <okr-header [i18n]="{ title: store.i18n.revisions() }" [isModal]="true" />
    <ion-content>
      <ion-list>
        @for (doc of revisions(); track doc.okey) {
          <ion-item>
            <ion-label>
              <h3>{{ doc.version }}</h3>
              <p>{{ doc.fullPath | fileName }} · {{ doc.dateOfDocLastUpdate | prettyDate }}</p>
              <!-- the person who uploaded this version: buildDocumentModel stamps authorName from the uploader -->
              @if (doc.authorName) {
                <p>{{ store.i18n.uploaded_by() }} {{ doc.authorName }}</p>
              }
            </ion-label>
          </ion-item>
        }
      </ion-list>
    </ion-content>
  `
})
export class DocumentRevisionsModal {
  private readonly modalController = inject(ModalController);
  protected readonly store = inject(DocumentStore);

  public revisions = input.required<DocumentModel[]>();

  public async close(): Promise<void> {
    await dismissOverlay(this.modalController, null, 'cancel');
  }
}
