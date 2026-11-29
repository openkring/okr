import { NgTemplateOutlet } from '@angular/common';
import { Component, inject } from '@angular/core';
import {
  ActionSheetController, ActionSheetOptions, IonButton, IonItem, IonLabel, IonList, IonNote,
  IonReorderGroup, ItemReorderEventDetail,
} from '@ionic/angular';

import { WebsiteNode } from '@okr/shared-models';
import { EmptyList, Spinner } from '@okr/shared-ui';
import { createActionSheetButton, createActionSheetDivider, createActionSheetOptions } from '@okr/shared-util-angular';
import { WebsiteTreeItem } from '@okr/cms-website-ui';
import { WebsiteI18n, WebsiteWarningCode, websiteUrl } from '@okr/cms-website-util';

import { HOME_NODE_ID, WebsiteSitemapStore } from './website-sitemap.store';

const WARNING_KEYS: Partial<Record<WebsiteWarningCode, keyof WebsiteI18n>> = {
  homeMissing: 'warning_home_missing',
};


/**
 * «+» on the top level: the three add actions. A plain function (not only a component method), so that a
 * host can open it without the tree being rendered — the sitemap's graph levels hide the tree.
 */
export async function showWebsiteTopActions(store: WebsiteSitemapStore, actionSheetController: ActionSheetController): Promise<void> {
  const i18n = store.i18n;
  const base = store.imgixBaseUrl();
  const options = createActionSheetOptions(i18n.sitemap_add_top());
  options.buttons.push(createActionSheetButton('node.addMenu', i18n.action_add_menu(), base, 'menu'));
  options.buttons.push(createActionSheetButton('node.addPage', i18n.action_add_page(), base, 'page'));
  options.buttons.push(createActionSheetButton('node.addLink', i18n.action_add_link(), base, 'link'));
  options.buttons.push(createActionSheetDivider());
  options.buttons.push(createActionSheetButton('cancel', i18n.cancel(), base, 'cancel'));
  await executeActions(store, actionSheetController, options, null);
}

/** The ActionSheet of one navigation node (fixed order, design §6.2 of 1.153). */
export async function showWebsiteNodeActions(store: WebsiteSitemapStore, actionSheetController: ActionSheetController, node: WebsiteNode): Promise<void> {
  const options = createActionSheetOptions(node.label || store.i18n.as_title());
  addActionSheetButtons(store, options, node);
  await executeActions(store, actionSheetController, options, node);
}

/** The fixed order of design §6.2 per node type; archived nodes and read-only users get none. */
function addActionSheetButtons(store: WebsiteSitemapStore, options: ActionSheetOptions, node: WebsiteNode): void {
  if (!store.canEdit() || node.isArchived) return;
  const i18n = store.i18n;
  const base = store.imgixBaseUrl();
  const push = (name: string, text: string, icon: string) => options.buttons.push(createActionSheetButton(name, text, base, icon));
  if (node.id === HOME_NODE_ID) {
    // the home page is not a navigation entry: only the page behind it and its URL '/'
    push('node.viewPage', i18n.action_view_page(), 'eye-on');
    push('node.editPage', i18n.action_edit_page(), 'edit');
    push('node.copyUrl', i18n.action_copy_url(), 'copy');
    options.buttons.push(createActionSheetDivider());
    options.buttons.push(createActionSheetButton('cancel', i18n.cancel(), base, 'cancel'));
    return;
  }
  switch (node.type) {
    case 'menu':
      push('node.addMenu', i18n.action_add_menu(), 'menu');
      push('node.addPage', i18n.action_add_page(), 'page');
      push('node.addLink', i18n.action_add_link(), 'link');
      push('node.edit', i18n.action_edit_entry(), 'edit');
      if (websiteUrl(node)) push('node.copyUrl', i18n.action_copy_url(), 'copy');
      push('node.move', i18n.action_move(), 'swap-vertical');
      push('node.archive', i18n.action_archive_entry(), 'archive');
      break;
    case 'page':
      // group «Seite»: the page document behind the entry
      push('node.viewPage', i18n.action_view_page(), 'eye-on');
      push('node.editPage', i18n.action_edit_page(), 'edit');
      options.buttons.push(createActionSheetDivider());
      // group «Menü»: the entry in the navigation
      push('node.edit', i18n.action_edit_entry(), 'edit');
      push('node.copyUrl', i18n.action_copy_url(), 'copy');
      push('node.move', i18n.action_move(), 'swap-vertical');
      push('node.archive', i18n.action_archive_entry(), 'archive');
      break;
    case 'link':
      push('node.edit', i18n.action_edit(), 'edit');
      push('node.copyUrl', i18n.action_copy_url(), 'copy');
      push('node.move', i18n.action_move(), 'swap-vertical');
      push('node.archive', i18n.action_archive(), 'archive');
      break;
  }
  options.buttons.push(createActionSheetDivider());
  options.buttons.push(createActionSheetButton('cancel', i18n.cancel(), base, 'cancel'));
}

/** `node` null = the top level (header «+»). */
async function executeActions(store: WebsiteSitemapStore, actionSheetController: ActionSheetController, options: ActionSheetOptions, node: WebsiteNode | null): Promise<void> {
  if (options.buttons.length === 0) return;
  const actionSheet = await actionSheetController.create(options);
  await actionSheet.present();
  const { data } = await actionSheet.onDidDismiss();
  if (!data) return;
  const parentId = node?.id ?? null;
  switch (data.action) {
    case 'node.addMenu':  await store.addMenu(parentId); break;
    case 'node.addPage':  await store.addPage(parentId); break;
    case 'node.addLink':  await store.addLink(parentId); break;
    case 'node.edit':     if (node) await store.edit(node); break;
    case 'node.editPage': if (node) await store.editPage(node); break;
    case 'node.viewPage': if (node) await store.viewPage(node); break;
    case 'node.copyUrl':  if (node) await store.copyUrl(node); break;
    case 'node.move':     if (node) await store.move(node); break;
    case 'node.archive':  if (node) await store.archive(node); break;
  }
}

/**
 * The editable navigation tree of one website (`websites/{siteId}`): the empty states, the create-site button,
 * publish and rollback, the home node and the recursive tree — reorder within a level by drag & drop, everything
 * else through the ActionSheet of a node (fixed order, design §6.2 of 1.153).
 * No header, no segment, no domains: the host (`Sitemap`, `WebsiteSitemap`) provides `WebsiteSitemapStore` and
 * sets its site id.
 */
@Component({
  selector: 'okr-website-nav-tree',
  standalone: true,
  imports: [
    NgTemplateOutlet, Spinner, EmptyList, WebsiteTreeItem,
    IonList, IonReorderGroup, IonItem, IonLabel, IonNote, IonButton,
  ],
  template: `
    @if (store.isLoading()) {
      <okr-spinner />
    } @else if (!store.website() && !store.isMissing()) {
      <okr-empty-list [message]="store.i18n.sitemap_unavailable()" />
    } @else if (!store.website()) {
      <okr-empty-list [message]="store.i18n.sitemap_no_site()" />
      @if (store.canEdit()) {
        <div class="ion-padding ion-text-center">
          <ion-button (click)="store.createSite()">{{ store.i18n.sitemap_create_site() }}</ion-button>
        </div>
      }
    } @else {
      @if (store.canEdit()) {
        <ion-item lines="none">
          <ion-label><ion-note>{{ store.lastPublishedText() }}</ion-note></ion-label>
          @if (store.canRollback() && store.website()?.lastPublishedVersion) {
            <ion-button slot="end" fill="clear" size="small" [disabled]="store.isPublishing()" (click)="store.rollback()">
              {{ store.i18n.rollback_action() }}
            </ion-button>
          }
          <ion-button slot="end" [disabled]="store.isPublishing()" (click)="store.publish()">
            {{ store.i18n.publish_button() }}
          </ion-button>
        </ion-item>
      }
      @for (code of store.siteLevelWarnings(); track code) {
        <ion-item lines="none">
          <ion-label><ion-note color="warning">{{ siteWarningText(code) }}</ion-note></ion-label>
        </ion-item>
      }
      <ion-list>
        @if (store.homeNode(); as home) {
          <okr-website-tree-item [node]="home" [depth]="0" [i18n]="store.i18n" [readOnly]="true" iconName="home"
            [draftCount]="store.draftsByPage().get(home.pageKey ?? '') ?? 0"
            (selected)="showActions($event)" />
        }
        @if (store.nav().length > 0) {
          <ng-container *ngTemplateOutlet="level; context: { $implicit: store.nav(), parentId: null, depth: 0 }" />
        }
      </ion-list>
      @if (store.nav().length === 0) {
        <okr-empty-list [message]="store.i18n.sitemap_empty()" />
      }
    }

    <!-- one reorder group per level; each child wraps its row and its own subtree -->
    <ng-template #level let-nodes let-parentId="parentId" let-depth="depth">
      <ion-reorder-group [disabled]="!store.canEdit()" (ionItemReorder)="onReorder(parentId, $any($event))">
        @for (node of nodes; track node.id) {
          <div>
            <okr-website-tree-item [node]="node" [depth]="depth" [i18n]="store.i18n" [readOnly]="!store.canEdit()"
              [warnings]="store.warningsByNode().get(node.id) ?? []"
              [draftCount]="node.type === 'page' ? (store.draftsByPage().get(node.pageKey ?? '') ?? 0) : 0"
              (selected)="showActions($event)" />
            @if (node.children?.length) {
              <ng-container *ngTemplateOutlet="level; context: { $implicit: node.children, parentId: node.id, depth: depth + 1 }" />
            }
          </div>
        }
      </ion-reorder-group>
    </ng-template>
  `,
})
export class WebsiteNavTree {
  protected readonly store = inject(WebsiteSitemapStore);
  private readonly actionSheetController = inject(ActionSheetController);

  protected siteWarningText(code: WebsiteWarningCode): string {
    const key = WARNING_KEYS[code];
    return key ? this.store.i18n[key]() : code;
  }

  protected async onReorder(parentId: string | null, ev: CustomEvent<ItemReorderEventDetail>): Promise<void> {
    // ionItemReorder bubbles: a drag in a nested menu also reaches every ancestor group. Only the
    // group that owns the dragged item handles it, with its own parentId.
    if (ev.target !== ev.currentTarget) return;
    const { from, to } = ev.detail;
    ev.detail.complete();
    await this.store.reorder(parentId, from, to);
  }

  /** «+» in the host's header: the three add actions on the top level. */
  public async showTopActions(): Promise<void> {
    await showWebsiteTopActions(this.store, this.actionSheetController);
  }

  public async showActions(node: WebsiteNode): Promise<void> {
    await showWebsiteNodeActions(this.store, this.actionSheetController, node);
  }
}
