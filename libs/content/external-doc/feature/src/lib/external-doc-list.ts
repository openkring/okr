import { AsyncPipe } from '@angular/common';
import { Capacitor } from '@capacitor/core';
import { Component, computed, effect, inject, untracked } from '@angular/core';
import {
  ActionSheetController, IonButton, IonButtons, IonCard, IonCardContent, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonList,
  IonMenuButton, IonTitle, IonToolbar,
} from '@ionic/angular';
import type { ActionSheetOptions } from '@ionic/angular';

import { ExternalDocItem } from '@okr/content-external-doc-ui';
import { readConnectReturn } from '@okr/content-external-doc-util';
import { TranslatePipe } from '@okr/shared-i18n';
import { ExternalDocModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, Spinner } from '@okr/shared-ui';
import { createActionSheetButton, createActionSheetDivider, createActionSheetOptions } from '@okr/shared-util-angular';
import { fill } from '@okr/shared-util-core';

import { ExternalDocStore } from './external-doc.store';

/**
 * «Google-Dokumente» — `/private/external-docs` (plan 1.7 Task 8). The header connects or disconnects the
 * member's Google account and shows which account is connected; «Dokument verknüpfen» opens the Google Picker,
 * then asks for the folder. Per document: «In Google bearbeiten», «Version jetzt übernehmen», «Automatisch
 * übernehmen» on/off, «Ordner öffnen», «Verknüpfung entfernen».
 *
 * The page is also the OAuth return target: `?connected=1#grant=<code>` or `?connected=0`. The constructor
 * reads and clears both synchronously, before anything async runs, so the one-time grant does not stay in the
 * address bar, the history or a later navigation breadcrumb.
 */
@Component({
  selector: 'okr-external-doc-list',
  standalone: true,
  imports: [
    SvgIconPipe, AsyncPipe, TranslatePipe, Spinner, EmptyList, ExternalDocItem,
    IonHeader, IonToolbar, IonButtons, IonButton, IonTitle, IonMenuButton, IonIcon,
    IonContent, IonList, IonItem, IonLabel, IonCard, IonCardContent,
  ],
  providers: [ExternalDocStore],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ store.i18n.title() }}</ion-title>
        @if (connection(); as conn) {
          <ion-buttons slot="end">
            @if (conn.status === 'active') {
              <ion-button (click)="store.linkFromPicker()" [disabled]="store.busy()">
                <ion-icon slot="start" src="{{ 'add-circle' | svgIcon }}" />
                <span class="ion-hide-sm-down">{{ store.i18n.link() }}</span>
              </ion-button>
            }
          </ion-buttons>
        }
      </ion-toolbar>
      <ion-toolbar>
        <ion-item lines="none">
          @if (connection(); as conn) {
            <ion-icon slot="start" src="{{ (conn.status === 'active' ? 'link' : 'warning') | svgIcon }}" />
            <ion-label class="ion-text-wrap">
              <h3>{{ connectedAs() }}</h3>
              @if (conn.status !== 'active') {
                <p>{{ store.i18n.reconnect_hint() }}</p>
              }
            </ion-label>
            @if (conn.status !== 'active' && !native) {
              <ion-button slot="end" (click)="store.connect()" [disabled]="store.busy()">
                <ion-icon slot="start" src="{{ 'login' | svgIcon }}" />
                {{ store.i18n.reconnect() }}
              </ion-button>
            }
            <ion-button slot="end" fill="outline" (click)="store.disconnect(conn.okey)" [disabled]="store.busy()">
              <ion-icon slot="start" src="{{ 'logout' | svgIcon }}" />
              {{ store.i18n.disconnect() }}
            </ion-button>
          } @else {
            <ion-label class="ion-text-wrap"><p>{{ native ? store.i18n.native_hint() : store.i18n.intro() }}</p></ion-label>
            @if (!native) {
              <ion-button slot="end" (click)="store.connect()" [disabled]="store.busy() || store.isLoading()">
                <ion-icon slot="start" src="{{ 'login' | svgIcon }}" />
                {{ store.i18n.connect() }}
              </ion-button>
            }
          }
        </ion-item>
      </ion-toolbar>
    </ion-header>

    <ion-content>
      @if (store.isLoading()) {
        <okr-spinner />
      } @else if (docs().length === 0) {
        <okr-empty-list [message]="store.i18n.empty()" />
        @if (!connection()) {
          <ion-card>
            <ion-card-content>{{ store.i18n.intro() }}</ion-card-content>
          </ion-card>
        }
      } @else {
        <ion-list lines="inset">
          @for (doc of docs(); track doc.okey) {
            <okr-external-doc-item
              [doc]="doc"
              [state]="store.stateOf(doc)"
              [folderName]="store.folderNameOf(doc.folderKey)"
              [errorText]="(doc.lastError | translate | async) ?? ''"
              [i18n]="store.i18n"
              (selected)="showActions($event)" />
          }
        </ion-list>
      }
    </ion-content>
  `,
})
export class ExternalDocList {
  protected readonly store = inject(ExternalDocStore);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  /** The server only accepts web origins for the OAuth return: the native shell cannot connect. */
  protected readonly native = Capacitor.isNativePlatform();
  protected readonly connection = computed(() => this.store.connection());
  protected readonly docs = computed(() => this.store.docs());
  protected readonly connectedAs = computed(() => fill(this.store.i18n.connected_as(), { email: this.connection()?.accountEmail ?? '' }));

  constructor() {
    // Read and clear the OAuth return FIRST, synchronously, also when connectFinish later fails.
    const ret = readConnectReturn(globalThis.location?.search ?? '', globalThis.location?.hash ?? '');
    if (ret.kind !== 'none') {
      const path = globalThis.location.pathname;
      // address bar + history entry only; no router navigation (Ionic could stack a second page instance)
      globalThis.history.replaceState(globalThis.history.state, '', path);
      void this.store.handleConnectReturn(ret);
    }

    // after connectFinish: name the account once its connection document has arrived
    effect(() => {
      const conn = this.store.justConnected();
      if (conn) untracked(() => void this.store.announceConnected(conn));
    });
  }

  protected async showActions(doc: ExternalDocModel): Promise<void> {
    const options = createActionSheetOptions(doc.title || this.store.i18n.as_title());
    this.addActionSheetButtons(options, doc);
    await this.executeActions(options, doc);
  }

  private addActionSheetButtons(options: ActionSheetOptions, doc: ExternalDocModel): void {
    const state = this.store.stateOf(doc);
    const i18n = this.store.i18n;
    if (state !== 'gone') {
      options.buttons.push(createActionSheetButton('externalDoc.edit', i18n.edit_in_google(), this.imgixBaseUrl, 'edit'));
    }
    if (state !== 'gone' && state !== 'reconnect') {
      options.buttons.push(createActionSheetButton('externalDoc.import', i18n.import_now(), this.imgixBaseUrl, 'reload'));
      options.buttons.push(doc.autoImport
        ? createActionSheetButton('externalDoc.autoOff', i18n.auto_off(), this.imgixBaseUrl, 'sync')
        : createActionSheetButton('externalDoc.autoOn', i18n.auto_on(), this.imgixBaseUrl, 'sync'));
    }
    if (doc.folderKey) {
      options.buttons.push(createActionSheetButton('externalDoc.folder', i18n.open_folder(), this.imgixBaseUrl, 'folder-open'));
    }
    options.buttons.push(createActionSheetDivider());
    options.buttons.push(createActionSheetButton('externalDoc.unlink', i18n.unlink(), this.imgixBaseUrl, 'trash'));
    options.buttons.push(createActionSheetButton('cancel', i18n.cancel(), this.imgixBaseUrl, 'cancel'));
  }

  private async executeActions(options: ActionSheetOptions, doc: ExternalDocModel): Promise<void> {
    if (options.buttons.length === 0) return;
    const actionSheet = await this.actionSheetController.create(options);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    if (!data) return;
    switch (data.action) {
      case 'externalDoc.edit': this.store.openInGoogle(doc.okey); break;
      case 'externalDoc.import': await this.store.importNow(doc.okey); break;
      case 'externalDoc.autoOn': await this.store.setAutoImport(doc.okey, true); break;
      case 'externalDoc.autoOff': await this.store.setAutoImport(doc.okey, false); break;
      case 'externalDoc.folder': await this.store.openFolder(doc.okey); break;
      case 'externalDoc.unlink': await this.store.unlink(doc.okey); break;
    }
  }
}
