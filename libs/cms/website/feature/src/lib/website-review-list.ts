import { Component, computed, inject, input } from '@angular/core';
import {
  ActionSheetController, ActionSheetOptions, IonButton, IonButtons, IonCol, IonContent, IonGrid, IonHeader, IonIcon,
  IonItem, IonLabel, IonMenuButton, IonNote, IonPopover, IonRow, IonSpinner, IonTitle, IonToggle, IonToolbar,
} from '@ionic/angular';

import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import type { ReviewPageKind, WebsiteReviewRow } from '@okr/cms-website-render';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { contextMenuId } from '@okr/shared-util-core';
import { createActionSheetButton, createActionSheetDivider, createActionSheetOptions } from '@okr/shared-util-angular';
import { hasUnpublishedChanges } from '@okr/cms-website-util';

import { WebsiteReviewStore } from './website-review.store';

const PAGE_KINDS: ReviewPageKind[] = ['impressum', 'privacy', 'terms', 'styleguide'];

interface ProbeCell { kind: ReviewPageKind; symbol: string; url: string | null; title: string }

/**
 * The operator's list of every tenant website (spec 1.223, route `/operator/websites` in bka-app): state at a glance,
 * per-row actions in an ActionSheet (check links, edit, archive/unarchive, publish), list actions (add, CSV, print)
 * in the DB-driven context menu `websites-review-context` (`call` rows `add`, `exportCsv`, `print`).
 * Operator only: the callables refuse everybody else.
 */
@Component({
  selector: 'okr-website-review-list',
  standalone: true,
  imports: [
    SvgIconPipe, Spinner, EmptyList, ListFilter, Menu,
    IonHeader, IonPopover, IonToolbar, IonButtons, IonButton, IonTitle, IonMenuButton, IonIcon, IonContent,
    IonGrid, IonRow, IonCol, IonLabel, IonItem, IonToggle, IonNote, IonSpinner,
  ],
  providers: [WebsiteReviewStore],
  styles: [`
    ion-row.data { cursor: pointer; border-bottom: 1px solid var(--ion-color-light); align-items: center; }
    ion-col { word-break: break-word; }
    .probe { text-align: center; }
    .found { color: var(--ion-color-success); }
    .missing { color: var(--ion-color-danger); }
    .neutral { color: var(--ion-color-medium); }
    .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-left: 6px;
      background-color: var(--ion-color-warning); vertical-align: middle; }
    .archived { opacity: 0.6; }
    .tag { font-size: 0.8em; margin-left: 6px; }
    .row-spinner { width: 16px; height: 16px; margin-left: 6px; vertical-align: middle; }
    @media print {
      @page { size: A4 landscape; margin: 10mm; }
      .no-print { display: none !important; }
      ion-content { --overflow: visible; overflow: visible !important; contain: none !important; }
      ion-content::part(scroll) { position: static; overflow: visible; }
      ion-row.data { break-inside: avoid; }
      a { color: inherit; text-decoration: none; }
    }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary" class="no-print">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ filteredCount() }}/{{ count() }} {{ i18n.review_title() }}</ion-title>
        @if (menuItemsStore.canOpen(contextMenuName())) {
          <ion-buttons slot="end">
            <ion-button id="{{ popupId }}">
              <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
            </ion-button>
            <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true"
              (ionPopoverDidDismiss)="onPopoverDismiss($event)">
              <ng-template>
                <ion-content><okr-menu [menuName]="contextMenuName()" /></ion-content>
              </ng-template>
            </ion-popover>
          </ion-buttons>
        }
      </ion-toolbar>
      <div class="no-print">
        <okr-list-filter (searchTermChanged)="store.setFilter($event)" [showIcons]="false" />
        <ion-toolbar>
          <ion-item lines="none">
            <!-- drawn only once its text is there: Ionic hides a label that starts empty for good -->
            @if (i18n.review_show_archived(); as label) {
              <ion-toggle [checked]="store.showArchived()" (ionChange)="store.setShowArchived($event.detail.checked)"
                labelPlacement="end" justify="start">{{ label }}</ion-toggle>
            }
          </ion-item>
        </ion-toolbar>
      </div>
      <ion-toolbar color="primary">
        <ion-grid>
          <ion-row>
            <ion-col size="6" size-md="3"><ion-label><strong>{{ i18n.review_col_site() }}</strong></ion-label></ion-col>
            <ion-col size-md="1" class="ion-hide-md-down"><ion-label><strong>{{ i18n.review_col_tenant() }}</strong></ion-label></ion-col>
            <ion-col size="6" size-md="2"><ion-label><strong>{{ i18n.review_col_published() }}</strong></ion-label></ion-col>
            <ion-col size-md="1" class="ion-hide-md-down probe"><ion-label><strong>{{ i18n.review_col_impressum() }}</strong></ion-label></ion-col>
            <ion-col size-md="1" class="ion-hide-md-down probe"><ion-label><strong>{{ i18n.review_col_privacy() }}</strong></ion-label></ion-col>
            <ion-col size-md="1" class="ion-hide-md-down probe"><ion-label><strong>{{ i18n.review_col_terms() }}</strong></ion-label></ion-col>
            <ion-col size-md="2" class="ion-hide-md-down probe"><ion-label><strong>{{ i18n.review_col_styleguide() }}</strong></ion-label></ion-col>
            <ion-col size-md="1" class="ion-hide-md-down probe"><ion-label><strong>{{ i18n.review_col_cookie() }}</strong></ion-label></ion-col>
          </ion-row>
        </ion-grid>
      </ion-toolbar>
    </ion-header>

    <ion-content>
      @if (store.loading()) {
        <okr-spinner />
        <p class="ion-padding ion-text-center"><ion-note>{{ i18n.review_loading() }}</ion-note></p>
      } @else if (filteredCount() === 0) {
        <okr-empty-list [message]="i18n.review_empty()" />
      } @else {
        <ion-grid>
          @for (row of viewRows(); track row.siteId) {
            <ion-row class="data" [class.archived]="row.isArchived" (click)="showActions(row.source)">
              <ion-col size="6" size-md="3">
                <ion-label>
                  @if (row.url) {
                    <a [href]="row.url" target="_blank" rel="noopener noreferrer" (click)="$event.stopPropagation()">{{ row.name }}</a>
                  } @else {
                    {{ row.name }}
                  }
                  @if (row.isArchived) { <ion-note class="tag">{{ i18n.review_archived() }}</ion-note> }
                  @if (row.busy) { <ion-spinner class="row-spinner no-print" name="crescent" /> }
                </ion-label>
              </ion-col>
              <ion-col size-md="1" class="ion-hide-md-down"><ion-label>{{ row.tenantId }}</ion-label></ion-col>
              <ion-col size="6" size-md="2">
                <ion-label>
                  {{ row.published }}
                  @if (row.draftChanged) { <span class="dot" [title]="i18n.review_draft_changed()"></span> }
                </ion-label>
              </ion-col>
              @for (cell of row.probes; track cell.kind) {
                <ion-col [sizeMd]="cell.kind === 'styleguide' ? '2' : '1'" class="ion-hide-md-down probe">
                  @if (cell.url) {
                    <a class="found" [href]="cell.url" [title]="cell.title" target="_blank" rel="noopener noreferrer"
                      (click)="$event.stopPropagation()">{{ cell.symbol }}</a>
                  } @else {
                    <span [class]="cell.symbol === '✗' ? 'missing' : 'neutral'" [title]="cell.title">{{ cell.symbol }}</span>
                  }
                </ion-col>
              }
              <ion-col size-md="1" class="ion-hide-md-down probe">
                <ion-label>{{ row.cookieBannerEnabled ? i18n.review_cookie_on() : i18n.review_cookie_off() }}</ion-label>
              </ion-col>
            </ion-row>
          }
        </ion-grid>
      }
    </ion-content>
  `,
})
export class WebsiteReviewList {
  protected readonly store = inject(WebsiteReviewStore);
  protected readonly menuItemsStore = inject(MenuItemsStore);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;
  protected readonly i18n = this.store.i18n;

  /** route segment; one list of all websites today, kept so a partition needs no new route or menu url */
  public readonly listId = input('all');
  /** the menu document of the «…» button, from the route (`websites-review-context`) */
  public readonly contextMenuName = input.required<string>();
  protected readonly popupId = contextMenuId('c_websites_review');

  protected readonly count = computed(() => this.store.count());
  protected readonly filteredCount = computed(() => this.store.filteredRows().length);

  protected readonly viewRows = computed(() => {
    const checking = this.store.checking();
    const working = this.store.working();
    return this.store.filteredRows().map((row) => ({
      source: row,
      siteId: row.siteId,
      name: row.name || row.siteId,
      url: row.url,
      tenantId: row.tenantId,
      isArchived: row.isArchived,
      busy: row.siteId === checking || row.siteId === working,
      published: this.store.publishedText(row),
      draftChanged: hasUnpublishedChanges(row),
      cookieBannerEnabled: row.cookieBannerEnabled,
      probes: PAGE_KINDS.map((kind) => this.probeCell(row, kind)),
    }));
  });

  constructor() {
    void this.store.load();
  }

  /** ✓ linked to the page, ✗ missing, ? not checkable; terms are optional (–), archived sites are not probed (–) */
  private probeCell(row: WebsiteReviewRow, kind: ReviewPageKind): ProbeCell {
    const value = row.pages[kind];
    if (row.isArchived) return { kind, symbol: '–', url: null, title: '' };
    if (value === 'unknown') return { kind, symbol: '?', url: null, title: this.i18n.review_probe_unknown() };
    if (value) return { kind, symbol: '✓', url: value, title: this.i18n.review_probe_found() };
    if (kind === 'terms') return { kind, symbol: '–', url: null, title: this.i18n.review_probe_missing() };
    return { kind, symbol: '✗', url: null, title: this.i18n.review_probe_missing() };
  }

  /** List actions from the context menu: add a website, export the visible rows as CSV, print them. */
  protected async onPopoverDismiss($event: CustomEvent): Promise<void> {
    switch ($event.detail.data) {
      case 'add': await this.store.add(); break;
      case 'exportCsv': await this.store.exportCsv(); break;
      // ionPopoverDidDismiss fires after the popover has left the screen, so it is not printed
      case 'print': this.store.print(); break;
    }
  }

  protected async showActions(row: WebsiteReviewRow): Promise<void> {
    const options = createActionSheetOptions(row.name || row.siteId);
    this.addActionSheetButtons(options, row);
    await this.executeActions(options, row);
  }

  private addActionSheetButtons(options: ActionSheetOptions, row: WebsiteReviewRow): void {
    if (row.url && !row.isArchived) {
      options.buttons.push(createActionSheetButton('website.checkLinks', this.i18n.review_action_check_links(), this.imgixBaseUrl, 'link'));
    }
    options.buttons.push(createActionSheetButton('website.edit', this.i18n.review_action_edit(), this.imgixBaseUrl, 'edit'));
    if (row.isArchived) {
      options.buttons.push(createActionSheetButton('website.unarchive', this.i18n.review_action_unarchive(), this.imgixBaseUrl, 'undo'));
    } else {
      options.buttons.push(createActionSheetButton('website.archive', this.i18n.review_action_archive(), this.imgixBaseUrl, 'archive'));
    }
    // publish stays hidden for an archived site and for one whose templates were never deployed
    if (!row.isArchived && row.templateVersion) {
      options.buttons.push(createActionSheetButton('website.publish', this.i18n.review_action_publish(), this.imgixBaseUrl, 'upload'));
    }
    options.buttons.push(createActionSheetDivider());
    options.buttons.push(createActionSheetButton('cancel', this.i18n.review_cancel(), this.imgixBaseUrl, 'cancel'));
  }

  private async executeActions(options: ActionSheetOptions, row: WebsiteReviewRow): Promise<void> {
    switch (await this.present(options)) {
      case 'website.checkLinks': await this.store.checkLinks(row.siteId); break;
      case 'website.edit': await this.store.edit(row); break;
      case 'website.archive': await this.store.archive(row.siteId, true); break;
      case 'website.unarchive': await this.store.archive(row.siteId, false); break;
      case 'website.publish': await this.store.publish(row.siteId); break;
    }
  }

  private async present(options: ActionSheetOptions): Promise<string | undefined> {
    const actionSheet = await this.actionSheetController.create(options);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    return data?.action;
  }
}
