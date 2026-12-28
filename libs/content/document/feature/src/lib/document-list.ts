import { Component, DestroyRef, ElementRef, Injector, PLATFORM_ID, afterNextRender, computed, inject, input, linkedSignal, effect, output, signal, untracked, viewChild } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { AsyncPipe } from '@angular/common';
import { ActionSheetController, ActionSheetOptions, AlertController, IonButton, IonButtons, IonCol, IonThumbnail, IonContent, IonGrid, IonHeader, IonIcon, IonItem, IonLabel, IonMenuButton, IonPopover, IonRow, IonTitle, IonToolbar, ModalController, ToastController } from '@ionic/angular';


import { DEFAULT_DOCUMENT_ROOT_ROLE, DocumentModel, FolderModel, IMAGE_STYLE_SHAPE, ImageConfig, RoleName } from '@okr/shared-models';
import { DEFAULT_ACCEPT_ATTRIBUTE } from '@okr/shared-constants';
import { FILE_SOURCE_PICKER } from '@okr/shared-config';
import { FileNamePipe, FileSizePipe, PrettyDatePipe, SvgIconPipe, FileLogoPipe, ThumbnailUrlPipe } from '@okr/shared-pipes';
import { EmptyList, GalleryVideo, ListFilter, openImageGallery, showPdfView, Spinner, TileControl } from '@okr/shared-ui';
import { AppNavigationService, confirm, copyToClipboardWithConfirmation, createActionSheetButton, createActionSheetOptions, keepDefaultTrue, navigateByUrl, persistedSignal, notify, showToast } from '@okr/shared-util-angular';
import { TranslatePipe } from '@okr/shared-i18n';
import { fileName, fileSizeUnit, fill, getItemLabel, hasRole, contextMenuId } from '@okr/shared-util-core';

import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { MultiAvatar } from '@okr/cms-menu-ui';
import { FolderBreadcrumb, FolderTree, ROOT_CRUMB_KEY } from '@okr/content-folder-ui';
import { canDeleteDocument, canEditDocument, canUploadToFolder, FilesConfig, filesConfigUrl, FilesSortField, formatOfflineSyncedAt, hasRendering, isRootListId, offeredDocumentTypes, offlineChildFolders, offlineFolderDocuments, offlineMenuPlace, offlineTarget, OfflineDocumentModel, parseFilesConfig, resolveRendering, ROOT_LIST_ID, toGalleryImage, toVideoInfo, videoLink } from '@okr/content-document-util';
import { buildFolderTreeRows, canEditFolder, descendantFolderKeys, emptyFolderKeys, sortFoldersByName } from '@okr/content-folder-util';

import { VideoUrlService } from '@okr/content-document-data-access';
import { isPrivateVideo } from '@okr/cms-section-util';

import { FeatureStore } from '@okr/tenant-feature';
import { DocumentStore } from './document.store';
import { FileViewService } from './file-view.service';

/** vtracer takes raster input only — mirrors the guard in the vectorizeDocument CF. */
const VECTORIZABLE_MIME_TYPES = ['image/jpeg', 'image/png'];

/** md and up: the filter row starts visible there (phones keep the room for the list). */
const FILTER_VISIBLE_AT_START = typeof window !== 'undefined' && window.matchMedia?.('(min-width: 768px)').matches === true;

/** How long a press must last to count as a long-press (opens the item's actions, spec 1.189 Q5). */
const LONG_PRESS_MS = 500;
/** Movement (css px) after which a press counts as a scroll and the long-press is dropped. */
const LONG_PRESS_SLOP_PX = 10;

const NO_KEYS: ReadonlySet<string> = new Set();

@Component({
  selector: 'okr-document-list',
  standalone: true,
  imports: [
    SvgIconPipe, FileNamePipe, FileLogoPipe, FileSizePipe, PrettyDatePipe, ThumbnailUrlPipe,
    AsyncPipe, TranslatePipe,
    Spinner, ListFilter, EmptyList, Menu, MultiAvatar, FolderBreadcrumb, FolderTree, TileControl,
    IonToolbar, IonGrid, IonRow, IonCol, IonButton, IonIcon, IonLabel, IonHeader, IonButtons,
    IonTitle, IonMenuButton, IonContent, IonItem, IonPopover, IonThumbnail
  ],
  providers: [DocumentStore],
  styles: [`
    .clickable { cursor: pointer; user-select: none; }
    .droptarget { outline: 2px dashed var(--ion-color-primary); outline-offset: -2px; border-radius: 4px; }
    .dropzone { background: var(--ion-color-primary-tint); }
    .browser { display: flex; align-items: flex-start; min-height: 100%; }
    .browser > .sidebar { flex: 0 0 220px; width: 220px; min-width: 0; overflow-x: hidden; border-right: 1px solid var(--ion-color-light-shade); }
    .browser > .main { flex: 1 1 auto; min-width: 0; }
    /* with the sidebar on screen each pane scrolls on its own (ion-content's scroll is off then): a sidebar
       inside the one scroll area moved with the files, and the lower part of a long tree was unreachable */
    .browser.split { height: 100%; }
    .browser.split > .sidebar, .browser.split > .main { height: 100%; overflow-y: auto; overscroll-behavior: contain; }
    .folder-cover { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    .folder:focus { outline: none; }
    .folder:focus-visible { outline: 2px solid var(--ion-color-primary); outline-offset: -2px; border-radius: 4px; }
    .root-title:focus { outline: none; }
    .root-title:focus-visible { outline: 2px solid currentColor; outline-offset: 1px; border-radius: 4px; }
    .secondary { font-size: 0.8rem; }
    .offline-marker { font-size: 14px; vertical-align: middle; margin-inline-end: 4px; color: var(--ion-color-success); }
    .offline-marker.pending, .offline-marker.online-only { color: var(--ion-color-medium); }
    .offline-bar { display: flex; align-items: center; gap: 6px; padding: 6px 16px; font-size: 0.8rem; background: var(--ion-color-light); }
    .offline-bar ion-icon { font-size: 16px; flex: 0 0 auto; }
    @media (min-width: 1200px) { ion-toolbar.with-sidebar { --padding-start: 220px; } }
  `],
  template: `
  @if(canUpload()) {
    <!-- Input outside ALL Ionic web components so Safari's id lookup and
         label activation are not affected by slot/shadow DOM boundaries.
         Off-screen instead of display:none — Safari won't activate a display:none input via label. -->
    <input id="doc-files-input" type="file" multiple
           [accept]="acceptMimeTypes"
           style="position:fixed;top:-100px;left:-100px;width:1px;height:1px;opacity:0;"
           (click)="onFileInputClick($event)"
           (change)="onFilesSelected($event)" />
  }
  <ion-header>
    <!-- toolbar always renders so the folder breadcrumb is visible; in group view (contextMenuName='disable')
         the menu button, view toggle and context menu are hoisted to the group toolbar, so only the breadcrumb shows. -->
    <ion-toolbar [color]="color()">
      @if(contextMenuName() !== 'disable' && showMenuButton() === true) {
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
      }
      <!-- title: folder breadcrumb when filtered by folder AND the user is loaded
           (so the folder reads aren't denied during the auth-restore window),
           otherwise the document counts. -->
      <ion-title>
        @if(folderKey(); as fkey) {
          @if(currentUser()) {
            <okr-folder-breadcrumb [folderKey]="fkey" [rootLabel]="startedAtRoot() && rootAllowed() ? store.i18n.root() : ''" [lockFolderKey]="store.lockFolderKey()" [takeFocus]="browsed()" (folderSelected)="onFolderSelected($event)" />
          }
        } @else if (isRoot()) {
          <span #rootTitle class="root-title" tabindex="-1">{{ store.i18n.root() }}</span>
        } @else {
          {{ filteredDocumentsCount() }}/{{ documentsCount() }} {{ store.i18n.documents() }}
        }
      </ion-title>
      @if(canUpload() && !canChange()) {
        <!-- member upload into an upload-enabled folder: label→input (Safari-compatible, same
             pattern as the c-docs addFiles menu item) -->
        <ion-buttons slot="end">
          <label for="doc-files-input" style="cursor:pointer;display:flex;align-items:center;padding:0 12px;" (click)="onUploadLabelClick($event)">
            <ion-icon src="{{ 'upload' | svgIcon }}" style="font-size:24px;" color="primary" />
          </label>
        </ion-buttons>
      }
      @if(contextMenuName() !== 'disable') {
        <ion-buttons slot="end">
          @if(hasSidebar() && sidebarHasTree()) {
            <!-- the folder sidebar exists from xl up only (beside the app menu, lg leaves too little room for the files), so its toggle does too -->
            <ion-button class="ion-hide-lg-down" (click)="sidebarOpen.set(!sidebarOpen())">
              <ion-icon slot="icon-only" src="{{ 'menu' | svgIcon }}" />
            </ion-button>
          }
          @if(hasEmptySubFolders()) {
            <!-- «Leere Ordner ausblenden»: only offered while the folder on screen has empty sub-folders -->
            <ion-button (click)="hideEmptyFolders.set(!hideEmptyFolders())"
              [attr.title]="emptyToggleLabel()" [attr.aria-label]="emptyToggleLabel()">
              <ion-icon slot="icon-only" src="{{ (hideEmptyFolders() ? 'eye-on' : 'eye-off') | svgIcon }}" />
            </ion-button>
          }
          @if(subFolders().length > 1 || sidebarHasTree()) {
            <!-- folder order A→Z / Z→A (newest first for folders named by year or date): only where there are folders to order -->
            <ion-button (click)="foldersAsc.set(!foldersAsc())"
              [attr.title]="folderSortLabel()" [attr.aria-label]="folderSortLabel()">
              <ion-icon slot="icon-only" src="{{ (foldersAsc() ? 'arrow-up' : 'arrow-down') | svgIcon }}" />
            </ion-button>
          }
          <!-- list/grid view toggle — available to every viewer, left of the context menu -->
          <ion-button (click)="toggleView()">
            <ion-icon slot="icon-only" src="{{ viewIcon() | svgIcon }}" />
          </ion-button>
          <!-- menuExists: a context menu that is not in menuItems (e.g. c-files before its seed) would open
               a «Missing: …» popover; the role stays decided by canChange(), see forceVisibleSelf below -->
          @if(showContextMenu() || offlineEnabled()) {
            <ion-button id="{{ popupId }}">
              <ion-icon slot="icon-only" src="{{'ellipsis-vertical' | svgIcon }}" />
            </ion-button>
            <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true"  (ionPopoverDidDismiss)="onPopoverDismiss($event)" >
              <ng-template>
                <ion-content>
                  <!-- forceVisibleSelf: the button is already gated by canChange() (contentAdmin OR privileged),
                       but c-documents needs contentAdmin, which privileged does not satisfy → empty popover.
                       The entries keep their own roleNeeded gate. -->
                  @if(showContextMenu()) {
                    <okr-menu [menuName]="contextMenuName()" [forceVisible]="groupAdmin()" [forceVisibleSelf]="true" [toggleStates]="{ toggleFilter: showFilter(), toggleEditMode: editMode() }"/>
                  }
                  @if(offlineEnabled()) {
                    <!-- «Offline Daten» (spec 1.237 §3): the only entry of the offline page. No menuItems row: it is
                         for every member, but only in the native apps with the offline gate -->
                    <okr-multi-avatar icon="download" [label]="store.i18n.offline_menu()" (click)="openOfflinePage()" />
                  }
                </ion-content>
              </ng-template>
            </ion-popover>
          }
        </ion-buttons>
      } @else if(offlinePlace() === 'own') {
        <!-- embedded without a context menu (files section, saved view): a «…» with «Offline Daten» alone -->
        <ion-buttons slot="end">
          <ion-button id="{{ popupId }}">
            <ion-icon slot="icon-only" src="{{'ellipsis-vertical' | svgIcon }}" />
          </ion-button>
          <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true">
            <ng-template>
              <ion-content>
                <okr-multi-avatar icon="download" [label]="offlineMenuLabel()" (click)="openOfflinePage()" />
              </ion-content>
            </ng-template>
          </ion-popover>
        </ion-buttons>
      }
    </ion-toolbar>

    <!-- search and filters — toggled by the context-menu 'toggleFilter' action on every width; visible at
         the start from md up unless the view switched them off (showFilterBar). Hiding clears the
         filters; the @for over filterResetCount re-creates okr-list-filter so its searchbar is cleared too. -->
    @for(resetCount of [filterResetCount()]; track resetCount) {
      @if(showFilter()) {
      <okr-list-filter
        (searchTermChanged)="onSearchtermChange($event)"
        (tagChanged)="onTagSelected($event)" [tags]="tags()"
        (typeChanged)="onTypeSelected($event)" [types]="types()"
      />
      }
    }

    <!-- list header -->
    @if(isListView()) {
      <!-- with-sidebar: the column headers start where the file rows start, right of the sidebar -->
      <ion-toolbar color="primary" class="ion-hide-sm-down" [class.with-sidebar]="showSidebar()">
        <ion-grid>
          <ion-row>
            <ion-col size="6" class="clickable" (click)="setSort('title')">
              <ion-label><strong>{{ store.i18n.name() }}{{ sortIcon('title') }}</strong></ion-label>
            </ion-col>
            <ion-col size="2" class="clickable" (click)="setSort('type')">
              <ion-label><strong>{{ store.i18n.type() }}{{ sortIcon('type') }}</strong></ion-label>
            </ion-col>
            <ion-col size="2" class="clickable" (click)="setSort('size')">
              <ion-label><strong>{{ store.i18n.size() }}{{ sortIcon('size') }}</strong></ion-label>
            </ion-col>
            <ion-col size="2" class="clickable" (click)="setSort('dateOfDocLastUpdate')">
              <ion-label><strong>{{ store.i18n.lastUpdate() }}{{ sortIcon('dateOfDocLastUpdate') }}</strong></ion-label>
            </ion-col>
          </ion-row>
        </ion-grid>
      </ion-toolbar>
    }
  </ion-header>

<!-- list data -->
<ion-content #content [scrollY]="!splitPanes()" [class.dropzone]="dropUpload()"
  (dragover)="onContentDragOver($event)" (dragleave)="dropUpload.set(false)" (drop)="onContentDrop($event)">
  <div class="browser" [class.split]="splitPanes()">
  @if(showSidebar()) {
    <div class="sidebar ion-hide-lg-down">
      <okr-folder-tree [rows]="sidebarRows()" [selectedKey]="sidebarSelectedKey()"
        [expandLabel]="store.i18n.tree_expand()" [collapseLabel]="store.i18n.tree_collapse()"
        [rootLabel]="sidebarRootLabel()" [rootKey]="rootListId" [offlineKeys]="offlineKeys()" (folderSelected)="onSidebarSelected($event)" />
    </div>
  }
  <div class="main">
  @if(offlineProgressLabel(); as progressLabel) {
    <div class="offline-bar"><ion-icon src="{{ 'download' | svgIcon }}" /><span>{{ progressLabel }}</span></div>
  }
  @if(offlineStoredLabel(); as storedLabel) {
    <div class="offline-bar"><ion-icon src="{{ 'checkmark' | svgIcon }}" /><span>{{ storedLabel }}</span></div>
  }
  @if(isRoot() && !rootAllowed()) {
    <!-- the root needs appConfig.documentRootRole (default contentAdmin, spec 1.189) -->
    <okr-empty-list [message]="store.i18n.root_denied()" />
  } @else if(isLoading() && !fallbackActive()) {
    <okr-spinner />
  } @else {
    @if (isEmpty()) {
      <okr-empty-list [message]="store.i18n.empty()" />
    } @else {
      @if(isListView() === true) {
        <ion-grid>
          <!-- subfolders -->
          @for(folder of subFolders(); track folder.okey) {
            <ion-row class="folder" [okrTileControl]="folderLabel(folder)" (click)="onFolderClick(folder)" (contextmenu)="onFolderContextMenu($event, folder)"
              (pointerdown)="onPressStart($event, folder)" (pointermove)="onPressMove($event)" (pointerup)="onPressEnd()" (pointerleave)="onPressEnd()" (pointercancel)="onPressEnd()"
              [class.droptarget]="dropFolderKey() === folder.okey"
              (dragover)="onFolderDragOver($event, folder)" (dragleave)="dropFolderKey.set(undefined)"
              (drop)="onFolderDrop($event, folder)">
              <ion-col size="12">
                <ion-item lines="none">
                  <ion-thumbnail slot="start">
                    <ion-icon style="width: 100%; height: 100%;" src="{{ 'folder' | svgIcon }}" />
                  </ion-thumbnail>
                  <ion-label>
                    <h3>
                      @if(offlineKeys().has(folder.okey)) { <ion-icon class="offline-marker" src="{{ 'checkmark' | svgIcon }}" /> }
                      {{ folder.title || folder.name }}
                    </h3>
                    <p>{{ folderDocumentCounts().get(folder.okey) ?? 0 }} {{ store.i18n.file_count() }}</p>
                  </ion-label>
                </ion-item>
              </ion-col>
            </ion-row>
          }
          <!-- don't use 'document' here as it leads to confusions with HTML document -->
          @for(doc of sortedDocuments(); track doc.okey) {
            <ion-row (click)="onDocumentClick(doc)" (contextmenu)="onDocumentContextMenu($event, doc)" draggable="true"
              (pointerdown)="onPressStart($event, doc)" (pointermove)="onPressMove($event)" (pointerup)="onPressEnd()" (pointerleave)="onPressEnd()" (pointercancel)="onPressEnd()"
              (dragstart)="onDragStart($event, doc)" (dragend)="onDragEnd()">
              <ion-col size="12" size-sm="6">
                <ion-item lines="none">
                  <ion-thumbnail slot="start">
                    @if(doc.mimeType.startsWith('image/') || doc.mimeType === 'application/pdf') {
                      <!-- draggable=false: a native image drag would hijack the row's move drag -->
                      <img src="{{ doc.fullPath | thumbnailUrl}}" [alt]="doc.altText" draggable="false" />
                    } @else {
                      <ion-icon style="width: 100%; height: 100%;" src="{{ doc.fullPath | fileLogo }}" />
                    }
                  </ion-thumbnail>
                  <ion-label>
                    <h3>{{ doc.title }}</h3>
                    <!-- recursive view: name the folder the file sits in, the list mixes several -->
                    <p>{{ store.recursive() ? folderNameOf(doc) : (doc.fullPath | fileName) }}</p>
                    @switch(offlineState(doc)) {
                      @case('stored') { <p><ion-icon class="offline-marker" src="{{ 'checkmark' | svgIcon }}" /></p> }
                      @case('pending') { <p><ion-icon class="offline-marker pending" src="{{ 'download' | svgIcon }}" /></p> }
                      @case('onlineOnly') { <p class="secondary">{{ store.i18n.offline_onlineOnly() }}</p> }
                    }
                  </ion-label>
                </ion-item>
              </ion-col>
              <ion-col size="2" class="ion-hide-sm-down">
                <ion-item lines="none">
                  <ion-label class="secondary">{{ typeLabel(doc.type) | translate | async }}</ion-label>
                </ion-item>
              </ion-col>
              <ion-col size="2" class="ion-hide-sm-down" style="font-size:0.8rem;">
                <ion-item lines="none">
                  <ion-label style="font-size:0.8rem;">{{ doc.size | fileSize}}</ion-label>
                </ion-item>
              </ion-col>
              <ion-col size="2" class="ion-hide-sm-down" style="font-size:0.8rem;">
                <ion-item lines="none">
                  <ion-label style="font-size:0.8rem;">{{ doc.dateOfDocLastUpdate | prettyDate }}</ion-label>
                </ion-item>
              </ion-col>
            </ion-row>
          }
        </ion-grid>
      } @else {
        <ion-grid>
          <ion-row>
            <!-- subfolders -->
            @for(folder of subFolders(); track folder.okey) {
              <ion-col class="folder" [okrTileControl]="folderLabel(folder)" size="6" size-md="4" size-xl="3" (click)="onFolderClick(folder)" (contextmenu)="onFolderContextMenu($event, folder)"
                (pointerdown)="onPressStart($event, folder)" (pointermove)="onPressMove($event)" (pointerup)="onPressEnd()" (pointerleave)="onPressEnd()" (pointercancel)="onPressEnd()"
                [class.droptarget]="dropFolderKey() === folder.okey"
                (dragover)="onFolderDragOver($event, folder)" (dragleave)="dropFolderKey.set(undefined)"
                (drop)="onFolderDrop($event, folder)">
                <div style="position: relative; width: 100%; padding-bottom: 80%; overflow: hidden; border-radius: 4px; background: var(--ion-color-light);">
                  @if(folderCoverPath(folder); as cover) {
                    <!-- the folder's cover image (FolderModel.coverDocumentKey), as on the album -->
                    <img class="folder-cover" src="{{ cover | thumbnailUrl }}" alt="" draggable="false" />
                  } @else {
                    <ion-thumbnail style="position: absolute; inset: 0; --size: 100%; width: 100%; height: 100%;">
                      <ion-icon style="width: 60%; height: 60%; margin: 20%;" src="{{ 'folder' | svgIcon }}" />
                    </ion-thumbnail>
                  }
                </div>
                <p style="font-size: 0.75rem; margin: 4px 0 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">@if(offlineKeys().has(folder.okey)) { <ion-icon class="offline-marker" src="{{ 'checkmark' | svgIcon }}" /> }{{ folder.title || folder.name }} ({{ folderDocumentCounts().get(folder.okey) ?? 0 }})</p>
              </ion-col>
            }
            <!-- documents -->
            @for(doc of sortedDocuments(); track doc.okey) {
              <ion-col size="6" size-md="4" size-xl="3" (click)="onDocumentClick(doc)" (contextmenu)="onDocumentContextMenu($event, doc)" draggable="true"
                (pointerdown)="onPressStart($event, doc)" (pointermove)="onPressMove($event)" (pointerup)="onPressEnd()" (pointerleave)="onPressEnd()" (pointercancel)="onPressEnd()"
                (dragstart)="onDragStart($event, doc)" (dragend)="onDragEnd()">
                <div style="position: relative; width: 100%; padding-bottom: 80%; overflow: hidden; border-radius: 4px;">
                  <ion-thumbnail style="position: absolute; inset: 0; --size: 100%; width: 100%; height: 100%;">
                    @if(doc.mimeType.startsWith('image/') || doc.mimeType === 'application/pdf') {
                      <!-- draggable=false: a native image drag would hijack the row's move drag -->
                      <img src="{{ doc.fullPath | thumbnailUrl}}" [alt]="doc.altText" draggable="false" />
                    } @else {
                      <ion-icon style="width: 100%; height: 100%;" src="{{ doc.fullPath | fileLogo }}" />
                    }
                  </ion-thumbnail>
                </div>
                <p style="font-size: 0.75rem; margin: 4px 0 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                  @switch(offlineState(doc)) {
                    @case('stored') { <ion-icon class="offline-marker" src="{{ 'checkmark' | svgIcon }}" /> }
                    @case('pending') { <ion-icon class="offline-marker pending" src="{{ 'download' | svgIcon }}" /> }
                  }{{doc.fullPath | fileName}}</p>
                @if(offlineState(doc) === 'onlineOnly') {
                  <p class="secondary" style="margin: 0;">{{ store.i18n.offline_onlineOnly() }}</p>
                }
              </ion-col>
            }
          </ion-row>
        </ion-grid>
      }
    }
  }
  </div>
  </div>
</ion-content>
`
})
export class DocumentList {
  protected readonly store = inject(DocumentStore);
  private readonly featureStore = inject(FeatureStore);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly modalController = inject(ModalController);
  private readonly route = inject(ActivatedRoute);
  private readonly toastController = inject(ToastController);
  private readonly fileViewService = inject(FileViewService);
  private readonly videoUrls = inject(VideoUrlService);
  private readonly menuItemsStore = inject(MenuItemsStore);

  // inputs
  public readonly listId = input.required<string>();  // preset filter, e.g. p:path (with wildcard), t:tag, k:parentKey
  public readonly contextMenuName = input.required<string>();
  public color = input('secondary');
  public view = input<'list' | 'grid'>('grid'); // initial view mode
  // keepDefaultTrue: withComponentInputBinding() would otherwise set this to undefined on standalone
  public showMenuButton = input(true, { transform: keepDefaultTrue });
  public groupAdmin = input(false);
  /**
   * The group whose files segment this list renders ('' outside a GroupView). Needed so a
   * group admin's delete can be routed through the `deleteGroupContent` Cloud Function —
   * firestore.rules cannot grant deletion on group admin-ship alone.
   */
  public groupKey = input('');
  /** the host shows this list's menu in its own toolbar (group view), «Offline Daten» included */
  public readonly hoistedMenu = input(false);
  /**
   * A view handed in by a host (phase 3: the `files` section of a saved view). When set it replaces
   * what the route's query params say; `listId` still names the folder on screen.
   */
  public config = input<FilesConfig | undefined>(undefined);
  /**
   * A context-menu action this list does not handle itself, for the host — e.g. `editView` on a
   * saved view's page (`c-files`, spec 1.189 §3.6). Without a host listening it is simply dropped.
   */
  public readonly hostAction = output<string>();

  /* ---- query-param overrides ----
   * Read explicitly, NOT through withComponentInputBinding(): the router merges the three sources
   * as {...queryParams, ...params, ...data}, so a route's own `data` (this route sets view:'list')
   * silently WINS over ?view=. A link that wants a different view has to be honoured here.
   *   ?view=grid|list   initial view mode
   *   ?mime=image,pdf   restrict to the given file classes (see parseMimeFilter)
   */
  private readonly queryParamMap = toSignal(this.route.queryParamMap);
  private readonly viewParam = computed(() => {
    const view = this.queryParamMap()?.get('view');
    return view === 'grid' || view === 'list' ? view : undefined;
  });
  /**
   * The view (spec 1.189 §3.3): the `config` input, else the route — `:listId` plus the query params
   *   ?lock=1 ?recursive=1 ?types=a,b ?tags=a,b ?name=*.pdf ?sort=… ?asc=0 ?filters=0 (and ?mime, ?view).
   */
  protected readonly viewConfig = computed(() => this.config()
    ?? parseFilesConfig(this.listId(), name => this.queryParamMap()?.get(name) ?? null));
  protected readonly mimeFilter = computed(() => this.viewConfig().mime);

  // filters
  protected readonly searchTerm = linkedSignal(() => this.store.searchTerm());
  protected readonly selectedTag = linkedSignal(() => this.store.selectedTag());
  protected readonly selectedType = linkedSignal(() => this.store.selectedType());

  // data
  /** all files, before the filters; the offline copy's count while its list is shown (spec 1.237 §7) */
  protected documentsCount = computed(() => this.fallbackActive() ? this.offlineFolderDocuments().length : this.store.documentsCount());
  private readonly liveDocuments = computed(() => this.store.filteredDocuments() ?? []);
  /** the live list; the offline copy's list instead while the device is offline and the live one is empty (spec 1.237 §7) */
  protected filteredDocuments = computed<DocumentModel[]>(() => {
    const live = this.liveDocuments();
    return live.length > 0 ? live : this.offlineFallbackDocuments();
  });
  protected filteredDocumentsCount = computed(() => this.filteredDocuments().length);
  // sorting (list view header); grid view follows the same order
  protected readonly sortKey = linkedSignal<FilesSortField>(() => this.viewConfig().sort);
  protected readonly sortAsc = linkedSignal(() => this.viewConfig().sortAsc);
  protected readonly sortedDocuments = computed(() => {
    const key = this.sortKey();
    const dir = this.sortAsc() ? 1 : -1;
    return [...this.filteredDocuments()].sort((a, b) => dir * (key === 'size'
      ? (a.size ?? 0) - (b.size ?? 0)
      : String(a[key] ?? '').localeCompare(String(b[key] ?? ''))));
  });
  private readonly documentTypes = computed(() => this.store.appStore.getCategory('document_type'));
  /** the sub-folders on screen: without the empty ones while «Leere Ordner ausblenden» is on */
  protected subFolders = computed(() => {
    const live = this.store.subFolders();
    const folders = sortFoldersByName(live.length > 0 ? live : this.offlineFallbackFolders(), this.foldersAsc());
    if (!this.hideEmptyFolders()) return folders;
    const empty = this.emptyFolders();
    return folders.filter(f => !empty.has(f.okey));
  });

  /* ---- folder order: by name, A→Z (default) or Z→A, remembered per device; the sidebar tree follows it ---- */
  protected readonly foldersAsc = persistedSignal('okr.files.foldersAsc', true);
  /** names what a click does */
  protected readonly folderSortLabel = computed(() => this.foldersAsc() ? this.store.i18n.folders_sort_desc() : this.store.i18n.folders_sort_asc());

  /* ---- «Leere Ordner ausblenden»: off by default, remembered per device ---- */
  protected readonly hideEmptyFolders = persistedSignal('okr.files.hideEmpty', false);
  /** folders without a file in them or below them (any file, before the filters) */
  private readonly emptyFolders = computed(() => emptyFolderKeys(this.store.allFolders(), this.store.folderDocumentCounts()));
  /** the toggle shows only where it changes something: the folder on screen has an empty sub-folder */
  protected readonly hasEmptySubFolders = computed(() => {
    const empty = this.emptyFolders();
    return this.store.subFolders().some(f => empty.has(f.okey));
  });
  protected readonly emptyToggleLabel = computed(() => this.hideEmptyFolders() ? this.store.i18n.folders_show_empty() : this.store.i18n.folders_hide_empty());
  protected folderDocumentCounts = computed(() => this.store.folderDocumentCounts());
  /** a folder row has been opened: the breadcrumb takes the focus */
  protected readonly browsed = signal(false);
  private readonly rootTitle = viewChild<ElementRef<HTMLElement>>('rootTitle');
  private readonly injector = inject(Injector);
  protected isLoading = computed(() => this.store.isLoading());
  protected isEmpty = computed(() => this.filteredDocumentsCount() === 0 && this.subFolders().length === 0);
  protected tags = computed(() => this.store.getTags());
  /** the type filter's choices: a type of a switched-off block (e.g. `drawing` without `vectordraw`) is left out */
  protected types = computed(() => offeredDocumentTypes(this.store.appStore.getCategory('document_type'), this.featureStore.isEnabled()));
  protected sources = computed(() => this.store.appStore.getCategory('document_source'));
  protected readonly currentUser = computed(() => this.store.appStore.currentUser());
  public isListView = linkedSignal(() => (this.config()?.view ?? this.viewParam() ?? this.view()) === 'list');
  // filter row hidden by default; toggled via the context-menu 'toggleFilter' action
  /**
   * Whether the filter row shows. Visible at the start from md up unless the view switched it off, hidden on
   * phones. Until spec 1.189 the row was forced visible from md up, so «Filter ausblenden» did nothing on a
   * desktop; now the toggle decides on every width.
   */
  protected readonly showFilter = linkedSignal(() => this.viewConfig().showFilterBar && FILTER_VISIBLE_AT_START);
  // bumped on every hide, so okr-list-filter is re-created with an empty searchbar
  protected readonly filterResetCount = signal(0);
  // read-only by default: tapping a folder navigates into it, tapping a file opens the viewer overlay.
  // The context-menu 'toggleEditMode' action flips this to show the per-item action sheets.
  protected readonly editMode = signal(false);
  // list view → show the 'grid' icon (switch to grid); grid view → show the 'list' icon
  protected readonly viewIcon = computed(() => this.isListView() ? 'grid' : 'list');
  protected readOnly = computed(() => !hasRole('contentAdmin', this.currentUser()) && !hasRole('privileged', this.currentUser()) && !this.groupAdmin());
  protected readonly currentFolder = computed(() => this.store.currentFolder());
  protected readonly canUpload = computed(() => canUploadToFolder(this.currentFolder(), this.currentUser(), this.groupAdmin()));
  /* ---- offline folders (spec 1.237): native apps only, `enabled()` is false everywhere else ---- */
  private readonly offlineFolders = this.store.offlineFolders;
  private readonly alertController = inject(AlertController);
  private readonly router = inject(Router);
  private readonly appNavigationService = inject(AppNavigationService);
  /** whether the device has a network; kept by the window online/offline events */
  private readonly online = signal(true);
  protected readonly offlineEnabled = computed(() => this.offlineFolders.enabled());
  protected readonly offlinePlace = computed(() => offlineMenuPlace(this.offlineEnabled(), this.contextMenuName(), this.hoistedMenu()));
  /** for the host of a hoisted menu: show «Offline Daten» there, with this label, and call openOfflinePage() */
  public readonly showHoistedOfflineMenu = computed(() => this.offlinePlace() === 'host');
  public readonly offlineMenuLabel = computed(() => this.store.i18n.offline_menu());
  /** the pinned folders, for the markers */
  protected readonly offlineKeys = computed<ReadonlySet<string>>(() => this.offlineEnabled() ? this.offlineFolders.pinnedKeys() : NO_KEYS);
  /** the pinned folders and everything below them */
  private readonly offlineScope = computed<ReadonlySet<string>>(() => {
    if (!this.offlineEnabled()) return NO_KEYS;
    const scope = new Set<string>();
    for (const [key, folder] of Object.entries(this.offlineFolders.index().folders)) {
      scope.add(key);
      folder.subfolders.forEach(k => scope.add(k));
    }
    return scope;
  });
  /** the device is offline: edit, upload and delete are off (spec 1.237 §9) */
  protected readonly writeLocked = computed(() => this.offlineEnabled() && !this.online());
  /** the folder on screen when the device is offline and the folder lies in a pinned one; else undefined */
  private readonly offlineFallbackKey = computed(() => {
    const key = this.folderKey();
    return this.offlineEnabled() && !this.online() && key && this.offlineScope().has(key) ? key : undefined;
  });
  /** the offline copy's documents of the folder on screen (and below it in recursive views), before the filters */
  private readonly offlineFolderDocuments = computed<DocumentModel[]>(() => {
    const key = this.offlineFallbackKey();
    if (!key) return [];
    return offlineFolderDocuments(this.offlineFolders.index(), key, this.store.recursive())
      .map(m => ({ altText: '', ...m }) as DocumentModel);
  });
  /** what the list shows when the live list is empty and the device offline: the offline documents, filtered */
  private readonly offlineFallbackDocuments = computed<DocumentModel[]>(() =>
    this.offlineFolderDocuments().filter(this.store.matchesViewFilters()));
  /** the sub-folders of the folder on screen as the offline copy knows them, when the live ones are missing */
  private readonly offlineFallbackFolders = computed<FolderModel[]>(() => {
    const key = this.offlineFallbackKey();
    if (!key) return [];
    return offlineChildFolders(this.offlineFolders.index(), key).map(f => ({ okey: f.okey, name: f.name, parents: [key] }) as FolderModel);
  });
  protected readonly fallbackActive = computed(() => this.liveDocuments().length === 0
    && (this.offlineFolderDocuments().length > 0 || this.offlineFallbackFolders().length > 0));
  /** «12 von 40 Dateien gespeichert» / «Wartet auf WLAN» while a download runs */
  protected readonly offlineProgressLabel = computed(() => {
    const progress = this.offlineEnabled() ? this.offlineFolders.progress() : undefined;
    if (!progress) return '';
    const text = fill(this.store.i18n.offline_progress(), { done: progress.done, total: progress.total });
    return progress.waitingForWifi ? `${text} – ${this.store.i18n.offline_waitingWifi()}` : text;
  });
  /** «Offline gespeichert, Stand …» for the folder on screen when it is pinned, or its fallback list is shown */
  protected readonly offlineStoredLabel = computed(() => {
    const key = this.folderKey();
    if (!this.offlineEnabled() || !key) return '';
    const folders = this.offlineFolders.index().folders;
    // a sub-folder of a pinned folder shows the pinned folder's date
    const entry = folders[key] ?? Object.values(folders).find(f => f.subfolders.includes(key));
    if (!entry) return '';
    return fill(this.store.i18n.offline_stored(), { date: formatOfflineSyncedAt(entry.syncedAt, this.store.i18nService.getActiveLang()) });
  });

  protected readonly popupId = contextMenuId('c_docs');
  protected readonly folderKey = computed(() => this.getFolderName(this.store.listId()));
  /** the virtual root folder is on screen (spec 1.189) */
  protected readonly isRoot = computed(() => isRootListId(this.store.listId()));
  /** the browser was opened at the root, so its subfolders get a root crumb to return to it */
  protected readonly startedAtRoot = computed(() => isRootListId(this.listId()));
  protected readonly rootListId = ROOT_LIST_ID;
  /** may the user open the root «Alle Dateien»? `appConfig.documentRootRole`, default contentAdmin (spec 1.189) */
  protected readonly rootAllowed = computed(() =>
    hasRole(this.store.appStore.appConfig().documentRootRole ?? DEFAULT_DOCUMENT_ROOT_ROLE, this.currentUser()));
  /** the context menu document exists for this tenant (its role is checked by canChange, not here) */
  protected readonly menuExists = computed(() => (this.menuItemsStore.menuItems() ?? []).some(m => m.name === this.contextMenuName()));
  /** the context menu from menuItems; the popover may also hold «Offline Daten» alone */
  protected readonly showContextMenu = computed(() => this.canChange() && this.menuExists());

  /* ---- sidebar (spec 1.189 §3.4): the folder tree below the start folder, from xl up ---- */
  /** open/closed, remembered per device */
  protected readonly sidebarOpen = persistedSignal('okr.files.sidebar', true);
  /** a folder browser (root or a folder) in its own screen — not the group view's embedded list */
  protected readonly hasSidebar = computed(() =>
    this.contextMenuName() !== 'disable' && (this.isRoot() || this.folderKey() !== undefined)
    && (!this.startedAtRoot() || this.rootAllowed()));
  /** the sidebar is on screen: then sidebar and files scroll separately (see the `.split` styles) */
  protected readonly splitPanes = computed(() => this.showSidebar() && this.isSidebarWidth());
  /** xl and up — the width from which the sidebar shows (`ion-hide-lg-down`) */
  private readonly isSidebarWidth = signal(false);
  protected readonly showSidebar = computed(() => this.hasSidebar() && this.sidebarOpen() && this.sidebarHasTree());
  /**
   * The tree is worth a sidebar only with sub-folders below the start: at the root any folder, below a
   * locked start folder more than the start itself (a view of one folder showed a one-row sidebar).
   */
  protected readonly sidebarHasTree = computed(() =>
    this.sidebarRows().length > (this.sidebarStartKey() === ROOT_LIST_ID ? 0 : 1));
  /** the tree starts at the root, or at the start folder of a locked view (which then cannot be left) */
  private readonly sidebarStartKey = computed(() => this.store.lockFolderKey() || (this.startedAtRoot() ? ROOT_LIST_ID : this.listId().substring(2)));
  protected readonly sidebarRows = computed(() => {
    const start = this.sidebarStartKey();
    // while empty folders are hidden, the tree drops them too — but never the start or the folder on screen
    const empty = this.hideEmptyFolders() ? this.emptyFolders() : new Set<string>();
    const current = this.folderKey();
    const folders = this.store.allFolders().filter(f => !empty.has(f.okey) || f.okey === start || f.okey === current);
    const asc = this.foldersAsc();
    if (start === ROOT_LIST_ID) return buildFolderTreeRows(folders, undefined, asc);
    const keep = new Set([start, ...descendantFolderKeys(folders, start)]);
    return buildFolderTreeRows(folders.filter(f => keep.has(f.okey)), undefined, asc);
  });
  protected readonly sidebarRootLabel = computed(() => this.sidebarStartKey() === ROOT_LIST_ID ? this.store.i18n.root() : '');
  protected readonly sidebarSelectedKey = computed(() => this.isRoot() ? ROOT_LIST_ID : (this.folderKey() ?? ''));

  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  constructor() {
    if (isPlatformBrowser(inject(PLATFORM_ID))) {
      const media = window.matchMedia('(min-width: 1200px)');
      this.isSidebarWidth.set(media.matches);
      const onChange = (e: MediaQueryListEvent) => this.isSidebarWidth.set(e.matches);
      media.addEventListener('change', onChange);
      inject(DestroyRef).onDestroy(() => media.removeEventListener('change', onChange));

      this.online.set(navigator.onLine);
      const goOnline = () => this.online.set(true);
      const goOffline = () => this.online.set(false);
      window.addEventListener('online', goOnline);
      window.addEventListener('offline', goOffline);
      inject(DestroyRef).onDestroy(() => {
        window.removeEventListener('online', goOnline);
        window.removeEventListener('offline', goOffline);
      });
    }
    // spec 1.237 §6: a pinned folder that disappeared on the server is announced once, then forgotten
    effect(() => {
      const lost = this.offlineFolders.lostFolders();
      if (lost.length === 0) return;
      untracked(() => {
        for (const folder of lost) void showToast(this.toastController, fill(this.store.i18n.offline_folderGone(), { name: folder.name }));
        this.offlineFolders.acknowledgeLostFolders();
      });
    });
    effect(() => this.store.setListId(this.listId()));
    effect(() => this.store.setGroupKey(this.groupKey()));
    effect(() => this.store.setMimeFilter(this.mimeFilter()));
    effect(() => {
      const c = this.viewConfig();
      this.store.setPresets({
        presetTypes: c.types, presetTags: c.tags, namePattern: c.namePattern, recursive: c.recursive,
        // a lock only makes sense below the root: at the root there is nothing above to leave to.
        // The group view's files segment is always locked to the group's folder: its parent is «Gruppen»
        // (spec 1.189), which a member of one group has no reason to browse from there.
        lockFolderKey: this.groupKey() ? this.groupKey() : c.lockToFolder && c.folder !== ROOT_LIST_ID ? c.folder : '',
      });
    });
  }

  /******************************** setters (filter) ******************************************* */
  /** the accessible name of a folder row or tile */
  protected folderLabel(folder: FolderModel): string {
    return `${folder.title || folder.name}, ${this.folderDocumentCounts().get(folder.okey) ?? 0} ${this.store.i18n.file_count()}`;
  }

  protected onFolderSelected(key: string): void {
    this.store.setListId(key === ROOT_CRUMB_KEY ? ROOT_LIST_ID : `f:${key}`);
    // the root shows no breadcrumb that could take the focus from the chosen crumb: its title does
    if (key === ROOT_CRUMB_KEY) afterNextRender(() => this.rootTitle()?.nativeElement.focus({ preventScroll: true }), { injector: this.injector });
  }

  protected onSubfolderClick(key: string): void {
    // the row disappears with its folder. Released at once: the breadcrumb only takes over a lost focus.
    this.browsed.set(true);
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    this.store.setListId(`f:${key}`);
  }

  protected onSidebarSelected(key: string): void {
    this.store.setListId(key === ROOT_LIST_ID ? ROOT_LIST_ID : `f:${key}`);
  }

  protected setSort(key: FilesSortField): void {
    this.sortAsc.set(this.sortKey() === key ? !this.sortAsc() : true);
    this.sortKey.set(key);
  }

  protected sortIcon(key: FilesSortField): string {
    if (this.sortKey() !== key) return '';
    return this.sortAsc() ? ' ↑' : ' ↓';
  }

  protected onSearchtermChange(searchTerm: string): void {
    this.store.setSearchTerm(searchTerm);
  }

  protected onTagSelected(tag: string): void {
    this.store.setSelectedTag(tag);
  }

  protected onTypeSelected(type: string): void {
    this.store.setSelectedType(type);
  }

  protected readonly acceptMimeTypes = DEFAULT_ACCEPT_ATTRIBUTE;

  private readonly filePicker = inject(FILE_SOURCE_PICKER, { optional: true });

  /**
   * The labels (toolbar, menu row 'files-add') activate the hidden input. Inside a folder the app's
   * file-source picker takes over that click, so «Aus den Dokumenten» can link a stored document into the
   * folder; its «Hochladen» opens the file dialog from the sheet's own tap (Safari). At the root a
   * link adds nothing, so the input opens the dialog as before.
   */
  protected onFileInputClick(event: Event): void {
    if (!this.filePicker || this.writeLocked() || !this.store.listId().startsWith('f:')) return;
    event.preventDefault();
    void this.filePicker.pick({ preset: 'document', multiple: true }).then(async (result) => {
      if (result.kind === 'files') await this.store.addFiles(result.files);
      else if (result.kind === 'documents') await this.store.linkDocuments(result.documents);
    }).catch(async (ex: unknown) => {
      console.error('DocumentList.onFileInputClick: adding the picked files failed', ex);
      await showToast(this.toastController, this.store.i18n.update_error());
    });
  }

  protected onFilesSelected(event: Event): void {
    if (this.writeLocked()) return;
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    this.store.addFiles(files);
  }

  /******************************* drag & drop *************************************** */
  /** The document currently being dragged (in-app move), if any. */
  protected readonly dragged = signal<DocumentModel | undefined>(undefined);
  /** Folder currently hovered by a drag, for the drop highlight. */
  protected readonly dropFolderKey = signal<string | undefined>(undefined);
  /** External files hovering over the list, for the upload highlight. */
  protected readonly dropUpload = signal(false);

  protected onDragStart(event: DragEvent, doc: DocumentModel): void {
    if (this.writeLocked() || !canEditDocument(doc, this.currentFolder(), this.currentUser(), this.groupAdmin())) {
      event.preventDefault();
      return;
    }
    this.dragged.set(doc);
    event.dataTransfer?.setData('text/plain', doc.okey);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  }

  protected onDragEnd(): void {
    this.dragged.set(undefined);
    this.dropFolderKey.set(undefined);
  }

  protected onFolderDragOver(event: DragEvent, folder: FolderModel): void {
    if (!this.dragged()) return; // external file drops fall through to the content handler
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    this.dropFolderKey.set(folder.okey);
  }

  protected async onFolderDrop(event: DragEvent, folder: FolderModel): Promise<void> {
    const doc = this.dragged();
    if (!doc) return;
    event.preventDefault();
    event.stopPropagation(); // don't let the content handler treat this as an upload
    this.onDragEnd();
    await this.store.moveToFolder(doc, folder.okey);
  }

  protected onContentDragOver(event: DragEvent): void {
    if (this.writeLocked() || !this.canUpload() || !event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    this.dropUpload.set(true);
  }

  protected async onContentDrop(event: DragEvent): Promise<void> {
    this.dropUpload.set(false);
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (!files.length || !this.canUpload() || this.writeLocked()) return;
    event.preventDefault();
    await this.store.addFiles(files);
  }

  /******************************* long-press / right-click (spec 1.189 Q5) *************************************** */
  // A long-press or a right-click opens the item's ActionSheet in every mode, with only the actions the
  // user may take. A plain tap keeps its read-only meaning (open the folder / the viewer) outside edit mode.
  private pressTimer: ReturnType<typeof setTimeout> | undefined;
  private pressOrigin: { x: number; y: number } | undefined;
  /** the click that ends a long-press must not also open the item */
  private suppressClick = false;
  /** Android fires `contextmenu` on a long-press too: one sheet per gesture */
  private sheetOpen = false;

  protected onPressStart(event: PointerEvent, item: DocumentModel | FolderModel): void {
    if (event.pointerType === 'mouse') return; // a mouse has the right-click
    this.onPressEnd();
    this.pressOrigin = { x: event.clientX, y: event.clientY };
    this.pressTimer = setTimeout(() => {
      this.pressTimer = undefined;
      this.suppressClick = true;
      void this.openItemSheet(item);
    }, LONG_PRESS_MS);
  }

  /**
   * A finger that moves is scrolling, not pressing. Needed because WebKit sends no
   * `pointercancel` when a scroll starts under `touch-action: manipulation`
   * (bug 240917, see libs/shared/ui/src/styles/zoom-guard.css).
   */
  protected onPressMove(event: PointerEvent): void {
    if (!this.pressTimer || !this.pressOrigin) return;
    const dx = event.clientX - this.pressOrigin.x;
    const dy = event.clientY - this.pressOrigin.y;
    if (dx * dx + dy * dy > LONG_PRESS_SLOP_PX * LONG_PRESS_SLOP_PX) this.onPressEnd();
  }

  protected onPressEnd(): void {
    if (this.pressTimer) clearTimeout(this.pressTimer);
    this.pressTimer = undefined;
  }

  protected onDocumentContextMenu(event: Event, doc: DocumentModel): void {
    event.preventDefault();
    this.onPressEnd();
    void this.openItemSheet(doc);
  }

  protected onFolderContextMenu(event: Event, folder: FolderModel): void {
    event.preventDefault();
    this.onPressEnd();
    void this.openItemSheet(folder);
  }

  protected async onDocumentClick(doc: DocumentModel): Promise<void> {
    if (this.consumeSuppressedClick()) return;
    await this.showActions(doc);
  }

  protected async onFolderClick(folder: FolderModel): Promise<void> {
    if (this.consumeSuppressedClick()) return;
    await this.showFolderActions(folder);
  }

  private consumeSuppressedClick(): boolean {
    const suppressed = this.suppressClick;
    this.suppressClick = false;
    return suppressed;
  }

  private async openItemSheet(item: DocumentModel | FolderModel): Promise<void> {
    if (this.sheetOpen) return;
    this.sheetOpen = true;
    try {
      // Firestore hands back plain objects: tell the two apart by a field only folders have
      if ('parents' in item) await this.showFolderActions(item as FolderModel, true);
      else await this.showActions(item, true);
    } finally {
      this.sheetOpen = false;
    }
  }

  /******************************* actions *************************************** */
  public async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return; // dismissed without choosing an item (backdrop/escape) — not an error
    if (this.writeLocked() && ['add', 'addFiles', 'addFolder'].includes(selectedMethod)) {
      await this.showWriteLocked();
      return;
    }
    switch(selectedMethod) {
      case 'add':  await this.store.add(); break;
      case 'addFiles': break; // handled by the toolbar label→input (Safari-compatible)
      case 'addFolder': await this.store.addFolder(); break;
      case 'exportRaw': await this.store.export('raw'); break;
      case 'toggleFilter': this.toggleFilter(); break;
      case 'toggleEditMode': this.editMode.update(v => !v); break;
      default: this.hostAction.emit(selectedMethod);
    }
  }

/**
   * Displays an ActionSheet with all possible actions on a Document. Only actions are shown, that the user has permission for.
   * After user selected an action this action is executed.
   * @param document 
   */
  /** spec 1.237 §9: the upload label does nothing offline but tell why */
  protected onUploadLabelClick(event: Event): void {
    if (!this.writeLocked()) return;
    event.preventDefault();
    void this.showWriteLocked();
  }

  private async showWriteLocked(): Promise<void> {
    await showToast(this.toastController, this.store.i18n.offline_writeLocked());
  }

  protected async showActions(document: DocumentModel, forceSheet = false): Promise<void> {
    if (!this.editMode() && !forceSheet) {
      await this.openViewer(document);
      return;
    }
    const actionSheetOptions = createActionSheetOptions(this.store.i18n.as_title());
    this.addActionSheetButtons(actionSheetOptions, document);
    await this.executeActions(actionSheetOptions, document);
  }

  /**
   * Read-only tap on a file (spec 1.189): open it in a viewer inside the app — an image or a video in the
   * gallery overlay (prev/next across the images and videos of the list), a PDF in the PDF viewer. Other
   * files (office, archives, …) have no in-app viewer and open in the browser as before.
   */
  private async openViewer(document: DocumentModel): Promise<void> {
    // spec 1.237 §5: the offline copy first; false = no copy and online, take the online path
    if (this.offlineEnabled() && await this.store.openOffline(document)) return;
    const mime = document.mimeType ?? '';
    if (isGalleryDocument(document)) {
      await openImageGallery(this.modalController, this.galleryItems(), toGalleryImage(document), IMAGE_STYLE_SHAPE, undefined, {
        resolve: (video) => this.resolveVideo(video),
        labels: {
          download: this.store.i18n.download(),
          copyLink: this.store.i18n.folder_link(),
          linkCopied: this.store.i18n.viewer_link_copied(),
          error: this.store.i18n.viewer_video_error(),
        }
      });
    } else if (mime === 'application/pdf' && document.url) {
      await showPdfView(this.modalController, document.url, {
        title: document.title || fileName(document.fullPath), open: this.store.i18n.viewer_open(), download: this.store.i18n.download(),
        notFramed: this.store.i18n.viewer_not_framed(),
      });
    } else {
      await this.store.preview(document, false);
    }
  }

  /** How the viewer plays a video, as in the album: a private one from a signed URL, a legacy one from its mp4 rendering. */
  private async resolveVideo(video: ImageConfig): Promise<GalleryVideo> {
    const document = this.sortedDocuments().find((doc) => doc.okey === video.documentKey);
    if (!document) return { error: this.store.i18n.viewer_video_unavailable() };
    if (isPrivateVideo(document)) {
      const signed = await this.videoUrls.forPlayback(document.okey).catch(() => undefined);
      if (!signed) return { error: this.store.i18n.viewer_video_unavailable() };
      // the canonical link, not the signed URL: it outlives the signing window and re-checks access
      return {
        playUrl: signed.playback.url,
        downloadUrl: signed.downloadUrl ?? '',
        shareUrl: videoLink(this.store.appStore.appOrigin(), document.okey),
        info: toVideoInfo(document)
      };
    }
    if (!hasRendering(document, 'mp4')) return { error: this.store.i18n.viewer_video_pending() };
    return { storagePath: resolveRendering(document, 'mp4'), downloadUrl: document.url, info: toVideoInfo(document) };
  }

  /** Every image and video of the current (filtered) list, in display order — the viewer's prev/next range. */
  private galleryItems(): ImageConfig[] {
    return this.sortedDocuments().filter(isGalleryDocument).map(toGalleryImage);
  }

  /**
   * Folder tap: outside edit mode (or for plain members) navigate straight in; folder managers get an
   * action sheet. A long-press / right-click (`forceSheet`) always opens the sheet, with the actions the
   * user may take: open and «Link kopieren» for everybody, edit and delete for folder managers.
   */
  protected async showFolderActions(folder: FolderModel, forceSheet = false): Promise<void> {
    const canEdit = canEditFolder(folder, this.currentUser(), this.groupAdmin());
    if (!forceSheet && (!this.editMode() || !canEdit)) {
      this.onSubfolderClick(folder.okey);
      return;
    }
    const actionSheetOptions = createActionSheetOptions(this.store.i18n.as_title());
    actionSheetOptions.buttons.push(createActionSheetButton('folder.open', this.store.i18n.folder_open(), this.imgixBaseUrl, 'folder'));
    actionSheetOptions.buttons.push(createActionSheetButton('folder.link', this.store.i18n.folder_link(), this.imgixBaseUrl, 'link'));
    // a saved view is a page + section + menu row: content admins only, like the CMS editors that write them
    if (hasRole('contentAdmin', this.currentUser()) && !this.writeLocked()) {
      actionSheetOptions.buttons.push(createActionSheetButton('folder.publish', this.store.i18n.view_publish(), this.imgixBaseUrl, 'folder-open'));
    }
    if (canEdit && !this.writeLocked()) {
      actionSheetOptions.buttons.push(createActionSheetButton('folder.edit', this.store.i18n.folder_edit(), this.imgixBaseUrl, 'edit'));
      actionSheetOptions.buttons.push(createActionSheetButton('folder.delete', this.store.i18n.folder_delete(), this.imgixBaseUrl, 'trash'));
    }
    // not for kiosk devices: shared tablets keep no personal offline copy (spec 1.237 §8)
    if (this.offlineEnabled() && !hasRole('kiosk', this.currentUser())) {
      const pinned = this.offlineKeys().has(folder.okey);
      // pin needs the size check, which an offline cache read cannot do: offered online only
      if (pinned) actionSheetOptions.buttons.push(createActionSheetButton('folder.offlineUnpin', this.store.i18n.offline_unpin(), this.imgixBaseUrl, 'checkmark'));
      else if (this.online()) actionSheetOptions.buttons.push(createActionSheetButton('folder.offlinePin', this.store.i18n.offline_pin(), this.imgixBaseUrl, 'download'));
    }
    actionSheetOptions.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
    const actionSheet = await this.actionSheetController.create(actionSheetOptions);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    if (!data) return;
    switch (data.action) {
      case 'folder.offlinePin': await this.pinOffline(folder); break;
      case 'folder.offlineUnpin': await this.offlineFolders.unpin(folder.okey); break;
      case 'folder.open': this.onSubfolderClick(folder.okey); break;
      case 'folder.link': await this.copyFolderLink(folder); break;
      case 'folder.publish': await this.fileViewService.publish(folder, this.viewConfig()); break;
      case 'folder.edit': await this.store.editFolder(folder); break;
      case 'folder.delete': await this.store.deleteFolder(folder); break;
    }
  }

  /** «Offline verfügbar machen»: the size check first (refuse / confirm), then the download (spec 1.237 §3) */
  private async pinOffline(folder: FolderModel): Promise<void> {
    const i18n = this.store.i18n;
    const estimate = await this.offlineFolders.estimate(folder.okey);
    const size = fileSizeUnit(estimate.bytes, 1);
    if (estimate.verdict === 'refuse') {
      await notify(this.alertController, '', fill(i18n.offline_refuse(), { size }), i18n.ok());
      return;
    }
    if (estimate.verdict === 'confirm'
      && !await confirm(this.alertController, fill(i18n.offline_confirm(), { size, files: estimate.files }), i18n.ok(), i18n.cancel(), true)) return;
    await this.offlineFolders.pin(folder.okey);
  }

  /** the marker of a file row: stored, waiting to be downloaded, or never stored (spec 1.237 §3, §5) */
  protected offlineState(doc: DocumentModel | OfflineDocumentModel): '' | 'stored' | 'pending' | 'onlineOnly' {
    if (!this.offlineEnabled()) return '';
    if (this.offlineFolders.entry(doc.okey)) return 'stored';
    if (!(doc.folderKeys ?? []).some(k => this.offlineScope().has(k))) return '';
    return offlineTarget(doc as DocumentModel) ? 'pending' : 'onlineOnly';
  }

  /** the «Offline gespeichert» page: seed the link history so its back button returns to this list */
  public async openOfflinePage(): Promise<void> {
    const url = '/document/offline';
    this.appNavigationService.resetLinkHistory(this.router.url);
    this.appNavigationService.pushLink(url);
    await navigateByUrl(this.router, url);
  }


  /**
   * Fills the ActionSheet with all possible actions, considering the user permissions.
   * @param document
   */
  private addActionSheetButtons(actionSheetOptions: ActionSheetOptions, document: DocumentModel): void {
    const folder = this.currentFolder();
    if (canEditDocument(document, folder, this.currentUser(), this.groupAdmin()) && !this.writeLocked()) {
      actionSheetOptions.buttons.push(createActionSheetButton('document.edit', this.store.i18n.update(), this.imgixBaseUrl, 'edit'));
      actionSheetOptions.buttons.push(createActionSheetButton('document.update', this.store.i18n.upload_new(), this.imgixBaseUrl, 'upload'));
      // raster → SVG is the only conversion offered today, so only JPG/PNG can be vectorized
      if (VECTORIZABLE_MIME_TYPES.includes(document.mimeType)) {
        actionSheetOptions.buttons.push(createActionSheetButton('document.vectorize', this.store.i18n.vectorize(), this.imgixBaseUrl, 'image'));
      }
      // adds a folder key, leaving the current folder in place — the drag-and-drop path MOVES
      actionSheetOptions.buttons.push(createActionSheetButton('document.addToFolder', this.store.i18n.folder_add(), this.imgixBaseUrl, 'folder'));
    } else {
      actionSheetOptions.buttons.push(createActionSheetButton('document.view', this.store.i18n.view(), this.imgixBaseUrl, 'eye-on'));
    }
    actionSheetOptions.buttons.push(createActionSheetButton('document.download', this.store.i18n.download(), this.imgixBaseUrl, 'download'));
    actionSheetOptions.buttons.push(createActionSheetButton('document.share', this.store.i18n.share(), this.imgixBaseUrl, 'share'));
    if (this.store.getRevisions(document).length > 1) {
      actionSheetOptions.buttons.push(createActionSheetButton('document.showRevisions', this.store.i18n.view_revisions(), this.imgixBaseUrl, 'timeline'));
    }
    if (canDeleteDocument(document, folder, this.currentUser(), this.groupAdmin()) && !this.writeLocked()) {
      actionSheetOptions.buttons.push(createActionSheetButton('document.delete', this.store.i18n.delete(), this.imgixBaseUrl, 'trash'));
    }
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
          await this.store.delete(document, !canDeleteDocument(document, this.currentFolder(), this.currentUser(), this.groupAdmin()));
          break;
        case 'document.download':
          await this.store.download(document, false); // download is a read operation — available to every viewer
          break;
        case 'document.share':
          await this.store.share(document);
          break;
        case 'document.addToFolder':
          await this.store.promptAddToFolder(document,
            !canEditDocument(document, this.currentFolder(), this.currentUser(), this.groupAdmin()));
          break;
        case 'document.update':
          await this.store.update(document, !canEditDocument(document, this.currentFolder(), this.currentUser(), this.groupAdmin()));
          break;
        case 'document.edit':
          await this.store.edit(document, !canEditDocument(document, this.currentFolder(), this.currentUser(), this.groupAdmin()));
          break;
        case 'document.view':
          await this.store.edit(document, true);
          break;
        case 'document.preview':
          await this.store.preview(document, true);
          break;
        case 'document.showRevisions':
          await this.store.showRevisions(document);
          break;
        case 'document.vectorize':
          await this.store.vectorize(document, !canEditDocument(document, this.currentFolder(), this.currentUser(), this.groupAdmin()));
          break;
      }
    }
  }

  /** Show/hide the filter row. Hiding resets search, tag and type, so no invisible filter stays active. */
  private toggleFilter(): void {
    if (this.showFilter()) {
      this.store.setSearchTerm('');
      this.store.setSelectedTag('');
      this.store.setSelectedType('all');
      this.filterResetCount.update(n => n + 1);
    }
    this.showFilter.update(v => !v);
  }

  /** Flip between list and grid view. Public so a parent toolbar (group view) can drive the hoisted toggle. */
  public toggleView(): void {
    this.isListView.set(!this.isListView());
  }

  /** Whether the filter row is currently visible. Public so a parent (group view) can reflect it in a hoisted toggle menu item. */
  public isFilterVisible(): boolean {
    return this.showFilter();
  }

  /** Whether edit mode is on. Public so a parent (group view) can reflect it in a hoisted toggle menu item. */
  public isEditMode(): boolean {
    return this.editMode();
  }

  /**
   * «Link kopieren»: the link view of this folder with the current view's settings (filters, view, lock),
   * on the origin other people can open (`appOrigin`, not `capacitor://localhost` in the native app).
   */
  private async copyFolderLink(folder: FolderModel): Promise<void> {
    const url = filesConfigUrl({ ...this.viewConfig(), folder: folder.okey, view: this.isListView() ? 'list' : 'grid',
      sort: this.sortKey(), sortAsc: this.sortAsc() }, this.contextMenuName() === 'disable' ? 'c-documents' : this.contextMenuName());
    await copyToClipboardWithConfirmation(this.toastController, `${this.store.appStore.appOrigin()}${url}`);
  }

  /******************************* helpers *************************************** */
  /** i18n key of a document type's label (category `document_type`); '' for none */
  protected typeLabel(type: string | undefined): string {
    return getItemLabel(this.documentTypes(), type);
  }

  /** title of the folder a file sits in, for the recursive view; several folders → the first known one */
  protected folderNameOf(doc: DocumentModel): string {
    const names = this.store.folderNames();
    for (const key of doc.folderKeys ?? []) {
      const name = names.get(key);
      if (name) return name;
    }
    return '';
  }

  /** storage path of a folder's cover image, if it has one and the document is loaded */
  protected folderCoverPath(folder: FolderModel): string | undefined {
    if (!folder.coverDocumentKey) return undefined;
    return this.coverPaths().get(folder.coverDocumentKey);
  }
  private readonly coverPaths = computed(() => {
    const wanted = new Set(this.subFolders().map(f => f.coverDocumentKey).filter(k => !!k));
    const paths = new Map<string, string>();
    if (wanted.size === 0) return paths;
    for (const doc of this.store.documents()) {
      if (wanted.has(doc.okey) && doc.mimeType.startsWith('image/')) paths.set(doc.okey, doc.fullPath);
    }
    return paths;
  });

  public canChange(): boolean {
    return !this.readOnly();
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.store.currentUser());
  }

  private getFolderName(listId: string): string | undefined {
    if (listId.startsWith('f:')) return listId.substring(2);
    return undefined;
  }
}

/** What the full-screen viewer pages through. */
function isGalleryDocument(document: DocumentModel): boolean {
  const mime = document.mimeType ?? '';
  return mime.startsWith('image/') || mime.startsWith('video/');
}
