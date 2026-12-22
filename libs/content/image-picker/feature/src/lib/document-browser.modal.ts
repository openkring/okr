import { Component, inject, input, OnInit } from '@angular/core';
import { IonContent, IonSearchbar, IonToolbar, ModalController } from '@ionic/angular';

import { DocumentModel } from '@okr/shared-models';
import { ChangeConfirmation, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';

import { DocumentBrowserList } from './document-browser-list';
import { DocumentBrowserStore } from './document-browser.store';

/**
 * Picker: choose existing documents of the tenant instead of uploading one (spec 1.238 §6.6), grouped by
 * folder, with search. Only content documents are listed (isBrowsableDocument). Dismisses with the chosen
 * DocumentModel[] (role `confirm`); lazy — only ever reached through `await import('./document-browser.modal')`.
 */
@Component({
  selector: 'okr-document-browser-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, IonToolbar, IonSearchbar, IonContent, DocumentBrowserList],
  providers: [DocumentBrowserStore],
  template: `
    <okr-header [i18n]="{ title: store.i18n.browser_title() }" [isModal]="true" />
    @if (store.multiple() && store.checked().length > 0) {
      <okr-change-confirmation [i18n]="{ cancel: store.i18n.cancel(), save: store.i18n.browser_confirm() }"
        (saveClicked)="confirm()" (cancelClicked)="store.clearChecked()" />
    }
    <ion-toolbar color="light">
      <ion-searchbar [debounce]="150" [placeholder]="store.i18n.album_search()" [value]="store.searchTerm()"
        (ionInput)="store.setSearchTerm($any($event).detail.value ?? '')" />
    </ion-toolbar>
    <ion-content>
      <okr-document-browser-list (picked)="choose($event)" />
    </ion-content>
  `,
})
export class DocumentBrowserModal implements OnInit {
  protected readonly store = inject(DocumentBrowserStore);
  private readonly modalController = inject(ModalController);

  public readonly multiple = input(false);
  public readonly max = input<number | undefined>(undefined);

  public ngOnInit(): void {
    this.store.init(this.multiple(), this.max());
  }

  protected choose(documents: DocumentModel[]): Promise<boolean> {
    return dismissOverlay(this.modalController, documents, 'confirm');
  }

  protected confirm(): Promise<boolean> {
    return this.choose(this.store.checkedDocuments());
  }
}
