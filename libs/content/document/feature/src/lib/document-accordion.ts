import { Component, computed, effect, inject, input } from '@angular/core';
import { ActionSheetController, ActionSheetOptions, IonAccordion, IonButton, IonIcon, IonItem, IonLabel, IonList } from '@ionic/angular';

import { DocumentModel } from '@okr/shared-models';
import { FileLogoPipe, FileNamePipe, FileSizePipe, PrettyDatePipe, SvgIconPipe } from '@okr/shared-pipes';
import { CountPill, EmptyList, Spinner } from '@okr/shared-ui';
import { coerceBoolean } from '@okr/shared-util-core';
import { createActionSheetButton, createActionSheetOptions } from '@okr/shared-util-angular';

import { latestVersions } from '@okr/content-document-util';

import { DocumentStore } from './document.store';

@Component({
  selector: 'okr-documents-accordion',
  standalone: true,
  imports: [
    FileLogoPipe, PrettyDatePipe, FileSizePipe, SvgIconPipe, FileNamePipe,
    Spinner, EmptyList, CountPill,
    IonItem, IonLabel, IonButton, IonIcon, IonList, IonAccordion
  ],
  providers: [DocumentStore],
  styles: [`
    /* header actions take the header's text colour (contrast of its [color]), not a fixed secondary */
    ion-item[slot="header"] ion-button { --color: currentColor; }
    .info { font-size: 0.6rem; }
    .fileName { font-size: 0.9rem; }
    .header-icon {
      font-size: 20px;
      /* inherit the header item's text colour, i.e. the contrast of its [color] (white on primary) */
      color: inherit;
      margin-inline-end: 10px;
    }
    /* Ionic sets .accordion-expanded on the host while the accordion is open. The header sits on a
       coloured item, so only the weight changes — icon, label and pill keep their contrast colours. */
    ion-accordion.accordion-expanded ion-label { font-weight: 600; }
    `],
  template: `
  <ion-accordion toggle-icon-slot="start" value="documents">
    <ion-item slot="header" [color]="color()">
      <ion-icon class="header-icon" src="{{ 'document' | svgIcon }}" />
      <ion-label>{{ accordionTitle() }}</ion-label>
      <!-- an empty slotted pill still takes the end-slot margin and pushes the (+) inwards -->
      @if(documents().length > 0) {
        <okr-count-pill slot="end" [count]="documents().length" />
      }
      @if(!isReadOnly()) {
        <ion-button fill="clear" (click)="add()" size="default">
          <ion-icon slot="icon-only" src="{{'add-circle' | svgIcon }}" />
        </ion-button>
      }
    </ion-item>
    <div slot="content">
      @if((documents()); as documents) {
        @if(documents.length === 0) {
          <okr-empty-list [message]="store.i18n.empty()" />
        } @else {
          <ion-list lines="none">
            @for(document of documents; track document.okey) {
              <ion-item (click)="showActions(document)">
                <ion-icon src="{{ document.fullPath | fileLogo }}"></ion-icon>&nbsp;
                <ion-label>
                  <span class="info">{{ document.dateOfDocCreation | prettyDate }} / {{ document.size | fileSize }}</span>
                  <p class="fileName">{{ document.fullPath | fileName }}</p>
                </ion-label>
              </ion-item>
            }
          </ion-list>
        }
      } @else {
        <okr-spinner />
      }
    </div>
  </ion-accordion>
  `,
})
export class DocumentsAccordion {
  protected readonly store = inject(DocumentStore);
  private actionSheetController = inject(ActionSheetController);

  public parentKey = input.required<string>();
  public readonly color = input('primary');
  public readonly title = input<string | undefined>();
  public readonly readOnly = input<boolean>(true);
  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));

  protected readonly currentUser = computed(() => this.store.currentUser());
  /** only the newest version of each document; the older ones are behind «Versionen anzeigen» */
  protected readonly documents = computed(() => latestVersions(this.store.filteredDocuments() ?? []));
  protected readonly accordionTitle = computed(() => this.title() ?? this.store.i18n.documents());

  private imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  constructor() {
    effect(() => {
      this.store.setListId(`f:${this.parentKey()}`);
    });
  }

  protected async add(): Promise<void> {
    // no argument: add()'s parameter is the PRIOR VERSION key. The parent is already known to the store via
    // setListId(`f:<parentKey>`) in the constructor, and add() files the new document under that folder.
    await this.store.add();
  }

  /**
   * Displays an ActionSheet with all possible actions on a Document. Only actions are shown, that the user has permission for.
   * After user selected an action this action is executed.
   * @param document 
   */
  protected async showActions(document: DocumentModel): Promise<void> {
    if (this.readOnly()) {
      await this.store.download(document, false);
    } else {
      const actionSheetOptions = createActionSheetOptions(this.store.i18n.as_title());
      this.addActionSheetButtons(actionSheetOptions, document);
      await this.executeActions(actionSheetOptions, document);
    }
  }

  /**
   * Fills the ActionSheet with all possible actions, considering the user permissions.
   * readOnly is always false
   * @param document 
   */
  private addActionSheetButtons(actionSheetOptions: ActionSheetOptions, document: DocumentModel): void {
    actionSheetOptions.buttons.push(createActionSheetButton('document.download', this.store.i18n.download(), this.imgixBaseUrl, 'download'));
    actionSheetOptions.buttons.push(createActionSheetButton('document.edit', this.store.i18n.update(), this.imgixBaseUrl, 'edit'));
    actionSheetOptions.buttons.push(createActionSheetButton('document.update', this.store.i18n.upload_new(), this.imgixBaseUrl, 'upload'));
    if (this.store.getRevisions(document).length > 1) {
      actionSheetOptions.buttons.push(createActionSheetButton('document.showRevisions', this.store.i18n.view_revisions(), this.imgixBaseUrl, 'timeline'));
    }
    actionSheetOptions.buttons.push(createActionSheetButton('document.delete', this.store.i18n.delete(), this.imgixBaseUrl, 'trash'));
    actionSheetOptions.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
  }

  /**
   * Displays the ActionSheet, waits for the user to select an action and executes the selected action.
   * @param actionSheetOptions 
   * @param document 
   */
  private async executeActions(actionSheetOptions: ActionSheetOptions, document: DocumentModel): Promise<void> {
    if (actionSheetOptions.buttons.length > 0) {
      const actionSheet = await this.actionSheetController.create(actionSheetOptions);
      await actionSheet.present();
      const { data } = await actionSheet.onDidDismiss();
      if (!data) return;
      switch (data.action) {
        case 'document.delete':
          await this.store.delete(document, this.readOnly());
          break;
        case 'document.download':
          await this.store.download(document, false);
          break;
        case 'document.update':
          await this.store.update(document, this.readOnly());
          break;
        case 'document.edit':
          await this.store.edit(document, this.readOnly());
          break;
        case 'document.showRevisions':
          await this.store.showRevisions(document);
          break;
      }
    }
  }
}
