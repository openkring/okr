import { Browser } from "@capacitor/browser";
import { ModalController } from "@ionic/angular";

import { Dimensions, IMAGE_CONFIG_SHAPE, IMAGE_STYLE_SHAPE, ImageConfig, ImageStyle, ImageType, UserModel } from "@okr/shared-models";
import { DateFormat, debugMessage, getTodayStr, warn } from "@okr/shared-util-core";

import { GalleryVideos, ImageChoices, ImageViewModal } from "./image-view.modal";
import { ImageSliderModal } from "./image-slider.modal";
import type { ImageDetailAction, VideoInfo } from "./image-detail.modal";
import { activeFirebaseApp } from '@okr/shared-config';

export interface ValidationInfo {
  type: string,
  message: string
};

export interface ValidationInfoDictionary {
  username: ValidationInfo[],
  mandatoryName: ValidationInfo[],
  name: ValidationInfo[],
  email: ValidationInfo[],
  phone: ValidationInfo[],
  password: ValidationInfo[],
  confirm_password: ValidationInfo[],
  matching_passwords: ValidationInfo[],
  terms: ValidationInfo[],
}

/**
 * Index of `current` within `images` — the slide the full-screen viewer opens on.
 * Matches on documentKey when `current` carries one (two renderings of the same document share a
 * url), on url otherwise. Never negative: an image that is not in the gallery starts at slide 0.
 */
export function findImageIndex(images: ImageConfig[], current: ImageConfig): number {
  const index = current.documentKey
    ? images.findIndex((img) => img.documentKey === current.documentKey)
    : images.findIndex((img) => img.url === current.url);
  return Math.max(0, index);
}

/**
 * Open the full-screen viewer on `current`, paging prev/next across `gallery`.
 * The one place that pairs a gallery with its start index: every caller used to repeat the
 * findIndex, and each repetition was free to match on a different field.
 * `gallery` may be empty — the viewer then shows `current` alone.
 * `videos` is required when the gallery contains videos (ImageType.Video).
 * `detailAction` adds a command to the (i) dialog of an image.
 */
export async function openImageGallery(modalController: ModalController, gallery: ImageConfig[],
    current: ImageConfig, style: ImageStyle, cssClass = 'modal-fullscreen', videos?: GalleryVideos,
    detailAction?: (image: ImageConfig) => ImageDetailAction | undefined): Promise<void> {
  const images = gallery.length > 0 ? gallery : [current];
  await showZoomedImage(modalController, current.url, current.label, style, current.altText,
    cssClass, images, findImageIndex(images, current), undefined, videos, detailAction);
}

// show a zoomed version of the image in a modal.
// When `gallery` holds more than one image, the modal shows prev/next buttons (and ArrowLeft/ArrowRight
// keyboard support) to page through the list, starting at `startIndex`.
// `choices` adds a strip of pictures the shown one can be replaced with (single image only).
export async function showZoomedImage(modalController: ModalController, url: string, title: string, style: ImageStyle, altText = '', cssClass = 'modal-fixed-height', gallery: ImageConfig[] = [], startIndex = 0, choices?: ImageChoices, videos?: GalleryVideos, detailAction?: (image: ImageConfig) => ImageDetailAction | undefined): Promise<void> {
  const modal = await modalController.create({
    component: ImageViewModal,
    cssClass,
    componentProps: {
      title,
      altText,
      url,
      style,
      images: gallery,
      startIndex,
      choices,
      videos,
      detailAction
    }
  });
  modal.present();
  await modal.onWillDismiss();
}

// Open the full-screen image slider overlay (edge-to-edge, dark) starting at `startIndex`.
// The caption is each image's own Untertitel / Quelle (buildOverlayText).
// Prev/next buttons and ArrowLeft/ArrowRight/Escape keys page through / close the gallery.
// `autoplaySeconds` > 0 makes it a slideshow that starts by itself.
export async function showImageSlider(modalController: ModalController, images: ImageConfig[], style: ImageStyle, startIndex = 0, autoplaySeconds = 0): Promise<void> {
  const modal = await modalController.create({
    component: ImageSliderModal,
    cssClass: 'modal-fullscreen',
    componentProps: {
      images,
      startIndex,
      style,
      autoplaySeconds
    }
  });
  modal.present();
  await modal.onWillDismiss();
}

// Open the full-screen viewer for one video on its own (chat card, video section, learning room).
// The album and the file list page through videos and images together instead: openImageGallery with `videos`.
// `shareUrl` (private videos, spec 1.82): the canonical /video/<docKey> link; set → copy-link button.
export async function showVideoView(
  modalController: ModalController,
  source: { storagePath?: string; playUrl?: string },
  actionUrl: string,
  labels: { title: string; download: string; error: string; copyLink?: string; linkCopied?: string },
  shareUrl?: string,
  info?: VideoInfo
): Promise<void> {
  const video: ImageConfig = { ...IMAGE_CONFIG_SHAPE, type: ImageType.Video, label: labels.title };
  await openImageGallery(modalController, [], video, IMAGE_STYLE_SHAPE, undefined, {
    resolve: async () => ({ ...source, downloadUrl: actionUrl, shareUrl, info }),
    labels: {
      download: labels.download, error: labels.error,
      copyLink: labels.copyLink ?? '', linkCopied: labels.linkCopied ?? ''
    }
  });
}

export async function browse(url?: string): Promise<void> {
  if (url) {
    await Browser.open({ url: url });
  }
}

/**
 * Show a modal with a calendar view to select a date.
 * @param modalController
 * @returns the selected date as a string in ISO format (yyyy-mm-dd)
 */
export async function selectDate(modalController: ModalController, isoDate?: string, headerTitle?: string, intro?: string): Promise<string | undefined> {
  const modal = await modalController.create({
    component: (await import('./date-select.modal')).DateSelectModal,   // lazy: IonDatetime pulls in @angular/forms
    cssClass: 'modal-fit',
    componentProps: {
      isoDate,
      // labels: DateSelectModal resolves its own defaults; only an explicit title overrides them.
      i18n: headerTitle ? { title: headerTitle } : {},
      intro,
      locale: 'de-ch'
    }
  });
  modal.present();
  const { data, role } = await modal.onWillDismiss();
  if (role === 'confirm' && data) {
    if (typeof(data) === 'string') {
      return data;
    } else {
      warn('ui.util.selectDate: type of returned data is not string: ' + data);
    }
  }
  return undefined;
}

/**
 * Loads an image from storage path, calculates its dimensions (widht x height) and saves them back as metadata into storage.
 * @param path the relative path to the file in the firebase storage
 * @param currentUser the current user (used for logging)
 */
export async function updateImageDimensions(path: string, currentUser?: UserModel): Promise<Dimensions | undefined> {
  const { getDownloadURL, getStorage, ref } = await import('firebase/storage');
  const imageRef = ref(getStorage(activeFirebaseApp()), path);
  const url = await getDownloadURL(imageRef);
  const dimensions = await calculateDimensions(url, currentUser);
  await updateImageDimensionsMetadata(path, dimensions, currentUser);
  return dimensions;
}

/**
 * Updates given dimensions (widht, height) as metadata to an image with a given path in firebase storage.
 * @param path the path of the image in firebase storage
 * @param dimensions the dimensions (width, height)
 * @param currentUser the current user (used for logging)
 */
export async function updateImageDimensionsMetadata(path: string, dimensions?: Dimensions, currentUser?: UserModel): Promise<void> {
  if (!dimensions) {
    warn('ui.util.updateImageDimensionsMetadata: image metadata not updated as there were no dimensions given.');
    return;
  }
  try {
    const { getStorage, ref, updateMetadata } = await import('firebase/storage');
    const imageRef = ref(getStorage(activeFirebaseApp()), path);
    await updateMetadata(imageRef, {
      customMetadata: {
        width: dimensions.width,
        height: dimensions.height
      }
    });
    debugMessage(`ui.util.updateImageDimensionsMetadata: dimensions ${dimensions.width}x${dimensions.height} on image ${path} updated successfully.`, currentUser);
  } catch (error) {
    console.warn(`ui.util.updateImageDimensionsMetadata: error updating image metadata: `, error);
  }
}

/**
 * Calculate the dimensions of an image with a given url
 * @param url the url of the image
 * @param currentUser the current user (used for logging)
 * @returns the dimensions (width, height) or undefined if there was an error.
 */
export async function calculateDimensions(url: string, currentUser?: UserModel): Promise<Dimensions | undefined> {
  return new Promise((resolve) => {
    const img = new Image();
    img.src = url;

    img.onload = () => {
      const dims = { width: img.width + '', height: img.height + '' };
      debugMessage(`ui.util.calculateDimensions: image dimensions: width=${dims.width}, height=${dims.height}`, currentUser);
      resolve(dims);
    };

    img.onerror = (err) => {
      warn(`ui.util.calculateDimensions: error resolving dimensions: ${err}`);
      resolve(undefined);
    };
  });
}

/**
 * Retrieves the dimensions of an image on a given path in firebase storage.
 * @param path the relative path to the image in firebase storage
 * @returns the dimensions of the image (width, height in pixels)
 */
export async function getImageDimensionsFromMetadata(path: string): Promise<Dimensions | undefined> {
  const { getMetadata, getStorage, ref } = await import('firebase/storage');
  let dimensions: Dimensions | undefined = undefined;
  const imageRef = ref(getStorage(activeFirebaseApp()), path);
  const metadata = await getMetadata(imageRef);
  if (metadata.customMetadata?.width && metadata.customMetadata?.height) {
    dimensions = {
      width: metadata.customMetadata?.width,
      height: metadata.customMetadata?.height
    };
  }
  return dimensions;
}
