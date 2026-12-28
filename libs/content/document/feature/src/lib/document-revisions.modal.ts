import { Component, inject, input } from '@angular/core';
import { IonContent, IonIcon, IonItem, IonLabel, IonList, ModalController } from '@ionic/angular';

import { DocumentModel } from '@okr/shared-models';
import { FileLogoPipe, FileNamePipe, FileSizePipe, PrettyDatePipe } from '@okr/shared-pipes';
import { Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';

import { DocumentStore } from './document.store';

@Component({
  selector: 'okr-document-revisions-modal',
  standalone: true,
  imports: [
    FileLogoPipe, FileNamePipe, FileSizePipe, PrettyDatePipe,
    Header,
    IonContent, IonIcon, IonList, IonItem, IonLabel
  ],
  providers: [DocumentStore],
  template: `
    <okr-header [i18n]="{ title: store.i18n.revisions() }" [isModal]="true" />
    <ion-content>
      <ion-list>
        @for (doc of revisions(); track doc.okey) {
          <ion-item button [detail]="false" (click)="open(doc)">
            <ion-icon src="{{ doc.fullPath | fileLogo }}" slot="start" />
            <ion-label>
              <h3>{{ doc.fullPath | fileName }}</h3>
              <p>{{ store.i18n.version_label() }} {{ doc.version }} · {{ doc.dateOfDocLastUpdate | prettyDate }} · {{ doc.size | fileSize }}</p>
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

  /** Opens the file of the tapped version; the list stays open to compare. */
  protected async open(document: DocumentModel): Promise<void> {
    await this.store.download(document, false);
  }

  public async close(): Promise<void> {
    await dismissOverlay(this.modalController, null, 'cancel');
  }
}
