import { Component, inject, output } from '@angular/core';
import { IonCheckbox, IonIcon, IonItem, IonItemDivider, IonItemGroup, IonLabel, IonList } from '@ionic/angular';

import { documentFileIconName, documentLabel } from '@okr/content-image-picker-util';
import { DocumentModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, Spinner } from '@okr/shared-ui';

import { DocumentBrowserStore } from './document-browser.store';

/**
 * The document browser's list: the tenant's content documents grouped by folder (a document sits in
 * each of its folders). Single mode picks on tap; multiple mode toggles a check, capped at `max`
 * (the modal's change-confirmation takes them over).
 */
@Component({
  selector: 'okr-document-browser-list',
  standalone: true,
  imports: [IonList, IonItemGroup, IonItemDivider, IonItem, IonIcon, IonLabel, IonCheckbox, SvgIconPipe, EmptyList, Spinner],
  template: `
    @if (store.isLoading()) {
      <okr-spinner />
    } @else if (store.groups().length === 0) {
      <okr-empty-list [message]="store.i18n.browser_empty()" />
    } @else {
      <ion-list>
        @for (group of store.groups(); track group.folderKey) {
          <ion-item-group>
            <ion-item-divider color="light">
              <ion-label>{{ group.folderKey ? group.name : store.i18n.browser_unfiled() }}</ion-label>
            </ion-item-divider>
            @for (doc of group.documents; track doc.okey) {
              <ion-item button="true" detail="false" [disabled]="isBlocked(doc)" (click)="tap(doc)">
                <ion-icon slot="start" src="{{ icon(doc) | svgIcon:'filetypes' }}" />
                <ion-label>{{ label(doc) }}</ion-label>
                @if (store.multiple()) {
                  <ion-checkbox slot="end" [checked]="store.checked().includes(doc.okey)" aria-label="{{ label(doc) }}" />
                }
              </ion-item>
            }
          </ion-item-group>
        }
      </ion-list>
    }
  `,
})
export class DocumentBrowserList {
  protected readonly store = inject(DocumentBrowserStore);

  public readonly picked = output<DocumentModel[]>();

  protected label(doc: DocumentModel): string {
    return documentLabel(doc);
  }

  protected icon(doc: DocumentModel): string {
    return documentFileIconName(doc.mimeType);
  }

  /** once `max` documents are checked, the unchecked ones cannot be added */
  protected isBlocked(doc: DocumentModel): boolean {
    return this.store.multiple() && this.store.isFull() && !this.store.checked().includes(doc.okey);
  }

  protected tap(doc: DocumentModel): void {
    if (this.store.multiple()) this.store.toggle(doc.okey);
    else this.picked.emit([doc]);
  }
}
