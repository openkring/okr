import { Component, computed, CUSTOM_ELEMENTS_SCHEMA, effect, inject, input, output, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { ActionSheetController, IonCard, IonCardContent, IonCol, IonGrid, IonIcon, IonItem, IonRow, IonTitle, IonToolbar, ModalController } from '@ionic/angular';
import { AlbumSection, DocumentModel, ImageConfig, ImageType } from '@okr/shared-models';
import { SvgIconPipe, ThumbnailUrlPipe } from '@okr/shared-pipes';
import { browse, CategorySelect, ImageGrid, Label, GalleryVideo, ImageDetailAction, NamedImageGrid, openImageGallery, Spinner, TileControl } from '@okr/shared-ui';
import { hasRole, isSafeLinkTarget, warn } from '@okr/shared-util-core';
import { AppNavigationService, createActionSheetButton, createActionSheetOptions, downloadToBrowser, navigateByUrl } from '@okr/shared-util-angular';

import { FolderBreadcrumb } from '@okr/content-folder-ui';
import { canUploadIntoFolder } from '@okr/content-folder-util';
import { hasRendering, resolveRendering, toVideoInfo, videoLink } from '@okr/content-document-util';
import { VideoUrlService } from '@okr/content-document-data-access';
import { ContentReportService } from '@okr/comment-feature';
import { albumDetailUrl, isPrivateVideo, nextAlbumStyle, selectableAlbumStyles } from '@okr/cms-section-util';


import { AlbumStore } from './album-section.store';

/**
 * A Section that shows an album of folders and documents (see the folder/document domains).
 * It starts at AlbumConfig.folder — or, when that is empty, at the folder whose okey equals the
 * section name — and lets the user browse into its subfolders.
 * A folder is rendered with the first image it contains as background, overlaid with the folder
 * icon and its name. Clicking an image opens the full-screen viewer (prev/next/download/info).
 * A section with its own image list (AlbumConfig.images) shows that list instead of a folder. When its images
 * link to a page of the app, the tiles carry their names and a click asks: full screen or that page.
 * The album style (grid | pinterest | imgix | avatar) comes from the 'album_style' category.
 */
@Component({
  selector: 'okr-album-section',
  standalone: true,
  imports: [
    SvgIconPipe, ThumbnailUrlPipe,
    Spinner, Label, CategorySelect, ImageGrid, NamedImageGrid, FolderBreadcrumb, TileControl,
    IonCard, IonCardContent,
    IonGrid, IonRow, IonCol, IonItem, IonToolbar, IonTitle, IonIcon
  ],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  styles: [`
    ion-card-content { padding: 0px; }
    ion-card { padding: 0px; margin: 0px; border: 0px; box-shadow: none !important;}

    .folder-tile {
      position: relative;
      width: 100%;
      padding-bottom: 75%;
      overflow: hidden;
      border-radius: 6px;
      background: var(--ion-color-light);
      cursor: pointer;
    }
    .folder-tile img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    .folder-tile img.folder-logo { object-fit: contain; padding: 12%; opacity: 0.6; }
    .folder-overlay {
      position: absolute;
      inset: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 4px;
      background: rgba(0, 0, 0, 0.35);
      color: #fff;
      text-align: center;
      padding: 4px;
    }
    .folder-overlay ion-icon { font-size: 2rem; }
    .folder-overlay span { font-size: 0.85rem; font-weight: 600; overflow-wrap: anywhere; }
    /* the size and margins ion-item gives an icon in its start slot */
    .up { display: inline-flex; margin-top: 7px; margin-bottom: 7px; }
    .up ion-icon { font-size: 1.6em; }
    :host-context(.md) .up { margin-top: 12px; margin-bottom: 12px; margin-inline-end: 32px; color: rgba(var(--ion-text-color-rgb, 0, 0, 0), 0.54); }
    :host-context(.md) .up ion-icon { font-size: 1.5em; }
    [role='button']:focus-visible { outline: 3px solid var(--ion-color-primary); outline-offset: 1px; }
    .up:focus-visible { border-radius: 50%; }
  `],
  providers: [AlbumStore],
  template: `
    @if(isLoading()) {
      <okr-spinner />
    } @else {
      <!-- the folder toolbar means nothing for a fixed image list -->
      @if (store.explicitImages() === undefined) {
      <ion-toolbar>
        <ion-grid>
          <ion-row>
            <ion-col size="12" size-lg="8">
              <ion-item lines="none">
                @if(isTopFolder() === false) {
                  <!-- around the icon, not on it: ion-icon sets its own role -->
                  <span class="up" slot="start" [okrTileControl]="store.i18n.album_folder_up()" [tileEnabled]="canBrowse()" (click)="goUp()">
                    <ion-icon src="{{ 'arrow-up-circle' | svgIcon}}" />
                  </span>
                }
                @if(currentFolderKey(); as folderKey) {
                  <okr-folder-breadcrumb [folderKey]="folderKey" [enabled]="canBrowse()" [takeFocus]="browsed()" (folderSelected)="openFolder($event)" />
                } @else {
                  <ion-title>{{ title() }}</ion-title>
                }
              </ion-item>
            </ion-col>
            <!-- the category is empty until the reference data has loaded — okr-cat-select needs at least one item -->
            @if(showStyleSelect() && albumStyles().items.length > 0) {
              <ion-col size="12" size-lg="4">
                <okr-cat-select [category]="albumStyles()" [selectedItemName]="albumStyle()"
                  (selectedItemNameChange)="onAlbumStyleChange($event)" [withAll]="false" [readOnly]="false" />
              </ion-col>
            }
          </ion-row>
        </ion-grid>
      </ion-toolbar>
      }
      <ion-card>
        <ion-card-content>
          <!-- subfolders: cover image (or light background) + folder icon and name overlay -->
          @if(folders().length > 0 && foldersVisible()) {
            <ion-grid>
              <ion-row>
                @for(folder of folders(); track folder.okey) {
                  <ion-col size="6" size-md="4" size-xl="3">
                    <div class="folder-tile" [okrTileControl]="folderName(folder.label, folder.fileCount)" [tileEnabled]="canBrowse()"
                      (click)="openFolder(folder.okey)">
                      @if(folder.coverUrl) {
                        <img [src]="folder.coverUrl | thumbnailUrl" [alt]="folder.label" loading="lazy"
                          [class.folder-logo]="folder.isLogo" />
                      }
                      <div class="folder-overlay">
                        <ion-icon src="{{ 'folder' | svgIcon }}" />
                        <span>{{ folder.label }} ({{ folder.fileCount }})</span>
                      </div>
                    </div>
                  </ion-col>
                }
              </ion-row>
            </ion-grid>
          }

          @if(named()) {
            <okr-named-image-grid [images]="images()" [imgixBaseUrl]="imgixBaseUrl()" (imageClicked)="onImageClicked($event)" />
          } @else if(images().length > 0) {
            <okr-image-grid [images]="images()" [imageStyle]="imageStyle()" [imgixBaseUrl]="imgixBaseUrl()"
              [albumStyle]="albumStyle()" [interactive]="!editMode()" [imageBadges]="imageBadges()" [thumbUrls]="thumbUrls()" [pendingLabel]="''" [unavailableLabel]="store.i18n.album_video_unavailable()" (imageClicked)="onImageClicked($event)" />
          } @else if(folders().length === 0 || !foldersVisible()) {
            <okr-label>{{ store.i18n.album_empty() }}</okr-label>
          }
        </ion-card-content>
      </ion-card>
    }
  `
})
export class AlbumSectionComponent {
  private readonly modalController = inject(ModalController);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly appNavigationService = inject(AppNavigationService);
  private readonly router = inject(Router);
  private readonly reportService = inject(ContentReportService);
  protected readonly videoUrls = inject(VideoUrlService);
  protected store = inject(AlbumStore);

  // inputs
  public section = input<AlbumSection>();
  public editMode = input<boolean>(false);
  /** The section editor shows the album in edit mode, but its uploads go into the folder browsed to: folders open there too. */
  public browseInEditMode = input(false);
  /**
   * Deep link into a subfolder of the album. Empty (the default) starts at the configured root.
   * Kept in sync both ways: a change here browses there, and browsing emits folderChanged.
   */
  public folder = input<string>('');
  /** The album-style picker is editor chrome — a host that hard-configures the style hides it. */
  public showStyleSelect = input(true);
  /**
   * A fixed image list instead of the folder (travel journal, spec 1.113): the album shows exactly
   * these — local file URLs included — and reads no documents or folders.
   */
  public explicitImages = input<ImageConfig[] | undefined>(undefined);

  // outputs
  /** The folder the user browsed to, so a host can reflect it in the URL. */
  public folderChanged = output<string>();
  /**
   * With `emitImageClicks`, a tap on an image is handed to the host instead of opening the gallery
   * (travel journal: the author chooses between viewing and removing a photo).
   */
  public emitImageClicks = input(false);
  public imageSelected = output<ImageConfig>();
  /** small text per image, keyed by ImageConfig.label (travel journal: «❤ 2 · 💬 1») */
  public imageBadges = input<Record<string, string>>({});
  /** small version per image for the grid, keyed by ImageConfig.label (default style only) */
  public thumbUrls = input<Record<string, string>>({});

  // derived
  protected canBrowse = computed(() => !this.editMode() || this.browseInEditMode());
  protected imgixBaseUrl = computed(() => this.store.imgixBaseUrl());
  protected imageStyle = computed(() => this.store.imageStyle());
  protected albumStyle = computed(() => this.store.albumStyle());
  protected albumStyles = computed(() => selectableAlbumStyles(this.store.appStore.getCategory('album_style')));
  protected images = computed(() => this.store.images());
  /** the image list stored in the section itself; an empty one counts as none */
  private readonly storedImages = computed(() => {
    const images = this.section()?.properties?.images;
    return images?.length ? images : undefined;
  });
  /** a stored list whose images link to a page of the app: tiles with names and an action sheet */
  protected readonly named = computed(() => this.explicitImages() === undefined && !!this.storedImages()?.some((image) => albumDetailUrl(image)));
  protected folders = computed(() => this.store.folders());
  protected isLoading = computed(() => this.store.isLoading());
  protected title = computed(() => this.store.title());
  protected isTopFolder = computed(() => this.store.isTopFolder());
  protected currentFolderKey = computed(() => this.store.currentFolderKey());
  /**
   * Whether the subfolder tiles are shown. Purely a view preference of this visit — nothing is
   * persisted, so a shared link always opens with the folders visible.
   */
  public readonly foldersVisible = signal(true);
  /** the reader has changed the folder: the tile or arrow they used is gone, the breadcrumb takes the focus */
  protected readonly browsed = signal(false);

  constructor() {
    // explicit images first: setConfig then knows the album is in explicit mode and never opens
    // the tenant's documents stream for nothing
    effect(() => {
      const explicitImages = this.explicitImages() ?? this.storedImages();
      untracked(() => this.store.setExplicitImages(explicitImages));
    });
    // a separate effect: a new explicitImages array (every journal store change) must not re-run setConfig,
    // which would reset the folder the user just navigated to.
    effect(() => {
      const section = this.section();
      const folder = this.folder();
      // untracked: both methods read store state, which would otherwise re-run this effect on every browse step
      untracked(() => {
        this.store.setConfig(section?.properties, section?.name, section?.okey);
        if (folder) this.store.setFolder(folder);
      });
    });
  }

  /**
   * Upload files into the folder currently browsed. Public: the hosting page owns the file input
   * (Safari needs the trusted click on a <label>) and routes the selected files here, because the
   * album owns the current folder.
   */
  public async addFiles(files: File[]): Promise<void> {
    await this.store.addFiles(files);
  }

  /** Link documents picked from the storage into the folder currently browsed (no re-upload). */
  public async linkDocuments(documents: DocumentModel[]): Promise<void> {
    await this.store.linkDocuments(documents);
  }

  /** The hosting page's pick failed (picker, gallery, upload): logged and told, never silent. */
  public async addFailed(ex: unknown): Promise<void> {
    await this.store.addFailed(ex);
  }

  /**
   * Images and videos open the full-screen viewer with prev/next across all images and videos of
   * this folder; everything else is downloaded / opened.
   */
  protected async onImageClicked(image: ImageConfig): Promise<void> {
    if (this.editMode()) return;
    if (this.emitImageClicks()) {
      this.imageSelected.emit(image);
      return;
    }
    const detailUrl = this.named() ? albumDetailUrl(image) : undefined;
    if (detailUrl) {
      await this.showImageActions(image, detailUrl);
      return;
    }
    await this.openImage(image);
  }

  /** A named image: look at it in full screen, or open the page about it. */
  private async showImageActions(image: ImageConfig, detailUrl: string): Promise<void> {
    const imgixBaseUrl = this.imgixBaseUrl();
    const options = createActionSheetOptions(image.label);
    options.buttons.push(createActionSheetButton('album.fullscreen', this.store.i18n.album_open_fullscreen(), imgixBaseUrl, 'image'));
    options.buttons.push(createActionSheetButton('album.detail', this.store.i18n.album_open_detail(), imgixBaseUrl, 'eye-on'));
    options.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), imgixBaseUrl, 'cancel'));
    const actionSheet = await this.actionSheetController.create(options);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    if (data?.action === 'album.fullscreen') await this.openImage(image);
    if (data?.action === 'album.detail') {
      // the back button of the page returns to the album
      this.appNavigationService.resetLinkHistory(this.router.url);
      this.appNavigationService.pushLink(detailUrl);
      await navigateByUrl(this.router, detailUrl);
    }
  }

  private async openImage(image: ImageConfig): Promise<void> {
    if (!isGalleryItem(image)) {
      if (image.actionUrl) {
        if (isSafeLinkTarget(image.actionUrl)) await downloadToBrowser(this.store.toastController, image.actionUrl);
      } else browse(image.url);
      return;
    }
    const gallery = this.images().filter(isGalleryItem);
    await openImageGallery(this.modalController, gallery, image, this.imageStyle(), undefined, {
      resolve: (video) => this.resolveVideo(video),
      labels: {
        download: this.store.i18n.album_video_download(),
        copyLink: this.store.i18n.album_video_copy_link(),
        linkCopied: this.store.i18n.album_video_link_copied(),
        error: this.store.i18n.album_video_error()
      }
    }, (shown) => this.coverAction(shown) ?? this.reportAction(shown));
  }

  /** How the viewer plays an album video: a private one from a signed URL, a legacy one from its mp4 rendering. */
  private async resolveVideo(video: ImageConfig): Promise<GalleryVideo> {
    const doc = this.store.visibleDocuments().find((d) => d.okey === video.documentKey);
    if (!doc) return { error: this.store.i18n.album_video_unavailable() };
    if (isPrivateVideo(doc)) {
      let signed;
      try {
        signed = await this.videoUrls.forPlayback(doc.okey);
      } catch (ex) {
        warn(`AlbumSection: signing video for playback failed: ${ex}`);   // network / App Check failure
      }
      if (!signed) return { error: this.store.i18n.album_video_unavailable() };
      // The canonical link, not the signed URL: it outlives the signing window and re-checks access.
      return {
        playUrl: signed.playback.url,
        downloadUrl: signed.downloadUrl ?? '',
        shareUrl: videoLink(this.store.appStore.appOrigin(), doc.okey),
        info: toVideoInfo(doc)
      };
    }
    // legacy (spec 1.58): mp4 rendering in the public bucket — removed after the back-fill
    if (!hasRendering(doc, 'mp4')) return { error: this.store.i18n.album_video_pending() };
    return { storagePath: resolveRendering(doc, 'mp4'), downloadUrl: video.actionUrl, info: toVideoInfo(doc) };
  }

  protected onAlbumStyleChange(albumStyle: string): void {
    this.store.setAlbumStyle(albumStyle);
  }

  /** The accessible name of a folder tile, e.g. «Ordner Regatten (12)». */
  protected folderName(label: string, fileCount: number): string {
    return `${this.store.i18n.album_folder_label()} ${label} (${fileCount})`;
  }

  protected openFolder(folderKey: string): void {
    if (!this.canBrowse()) return;
    this.handOverFocus();
    this.store.setFolder(folderKey);
    this.folderChanged.emit(this.currentFolderKey());
  }

  /** Released at once: the breadcrumb may be ready before the tile disappears, and it only takes a lost focus. */
  private handOverFocus(): void {
    this.browsed.set(true);
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }

  protected goUp(): void {
    if (!this.canBrowse()) return;
    this.handOverFocus();
    this.store.goUp();
    this.folderChanged.emit(this.currentFolderKey());
  }

  /* ---------------- operations of the album page's toolbar and context menu (c-album) ----------------
     Public because the hosting page owns the menu: the album owns the folder currently
     browsed, so every one of these has to be answered here rather than by the page. */

  /** Pack every visible file of the current folder into one zip. */
  public async downloadAll(): Promise<void> {
    await this.store.downloadAll();
  }

  /** CSV listing of the files of the current folder. */
  public async exportCsv(): Promise<void> {
    await this.store.exportCsv();
  }

  /** Full-screen slideshow over the images of the current folder. */
  public async startSlideshow(): Promise<void> {
    await this.store.startSlideshow();
  }

  /** Create a subfolder below the folder currently browsed and step into it. */
  public async addFolder(): Promise<void> {
    await this.store.addFolder();
    this.folderChanged.emit(this.currentFolderKey());
  }

  /**
   * Whether the current folder shows any FILE at all — a folder holding only subfolders (the
   * root of an album, typically) shows none. Note this counts what the album actually renders,
   * after the showPdfs/showDocs/showVideos filter: a folder of PDFs in an album configured to
   * hide PDFs has no files by this measure, which is the right answer for a menu row that would
   * act on them.
   */
  public readonly hasVisibleFiles = computed(() => this.images().length > 0);

  /**
   * Whether the current user may upload into the folder currently open. Mirrors the `docs`
   * create rule, so the menu never offers an upload that Firestore will refuse — a plain member
   * on a folder without `membersMayUpload` used to get the file dialog, pick photos, and then a
   * "Missing or insufficient permissions" error per file.
   */
  public readonly canUpload = computed(() => canUploadIntoFolder(this.store.currentFolder(), this.store.currentUser()));

  /**
   * Whether any of those files is an IMAGE. Narrower than `hasVisibleFiles` on purpose: a
   * slideshow needs pictures, while a download or a CSV listing is happy with
   * a folder of PDFs.
   */
  public readonly hasImages = computed(() => this.images().some((image) => image.type === ImageType.Image));

  /** Whether the current folder has subfolders to show or hide. */
  public readonly hasFolders = computed(() => this.folders().length > 0);

  /** Show/hide the subfolder tiles. */
  public toggleFolders(): void {
    this.foldersVisible.update((visible) => !visible);
  }

  /** Switch to the next album layout; like the style picker, for this visit only. */
  public nextStyle(): void {
    this.store.setAlbumStyle(nextAlbumStyle(this.albumStyles(), this.albumStyle()));
  }

  /** «Melden» in the (i) dialog, for everyone who is not offered the cover action (App Store 1.2). */
  private reportAction(image: ImageConfig): ImageDetailAction | undefined {
    if (!this.store.currentUser()) return undefined;
    const label = this.reportService.i18n.action();
    return {
      label,
      doneLabel: label,
      icon: 'alert-circle',
      done: false,
      run: () => this.reportService.report({ kind: 'picture', text: image.label, reference: `document.${image.documentKey ?? ''}` })
    };
  }

  /** «Als Ordnerbild wählen» in the (i) dialog of an image, for content admins inside a folder. */
  private coverAction(image: ImageConfig): ImageDetailAction | undefined {
    const documentKey = image.documentKey;
    const folder = this.store.currentFolder();
    if (!documentKey || !folder || image.type !== ImageType.Image || this.store.explicitImages() !== undefined) return undefined;
    if (!hasRole('contentAdmin', this.store.currentUser())) return undefined;
    return {
      label: this.store.i18n.album_cover_select(),
      doneLabel: this.store.i18n.album_cover_selected(),
      icon: 'image',
      done: folder.coverDocumentKey === documentKey,
      run: () => this.store.setCover(documentKey)
    };
  }
}

/** What the full-screen viewer pages through. */
function isGalleryItem(image: ImageConfig): boolean {
  return image.type === ImageType.Image || image.type === ImageType.Video;
}
