import { isPickerCancellation } from '@okr/shared-util-core';

/**
 * Let the user choose photos from the device gallery (iOS / Android apps).
 * `@capacitor/camera` is imported on demand, so it stays out of the eager bundle.
 * @param multiple true: several photos; false: exactly one
 * @param limit the most photos the picker lets the user select (only with `multiple`); no limit when unset
 * @returns the chosen photos as files; an empty list when the user cancels
 */
export async function pickGalleryFiles(multiple: boolean, limit?: number): Promise<File[]> {
  const { Camera, MediaTypeSelection } = await import('@capacitor/camera');
  let picked;
  try {
    picked = await Camera.chooseFromGallery({
      mediaType: MediaTypeSelection.Photo,
      allowMultipleSelection: multiple,
      ...(multiple && limit !== undefined ? { limit } : {}),
      quality: 90,
    });
  } catch (ex) {
    // cancelling the picker is normal control flow, not an error
    if (isPickerCancellation(ex)) return [];
    throw ex;
  }
  const files: File[] = [];
  for (const result of picked.results) {
    if (!result.webPath) continue;
    files.push(await fileFromWebPath(result.webPath));
  }
  return files;
}

/** Load a photo the web view can reach (`webPath` of the Capacitor camera) as a File. */
export async function fileFromWebPath(webPath: string): Promise<File> {
  const response = await fetch(webPath);
  const blob = await response.blob();
  return new File([blob], fileNameOf(webPath, blob.type), { type: blob.type, lastModified: Date.now() });
}

function fileNameOf(webPath: string, mimeType: string): string {
  const last = decodeURIComponent(webPath.split('?')[0].split('/').pop() ?? '');
  if (/\.[A-Za-z0-9]+$/.test(last)) return last;
  const extension = mimeType.split('/')[1] ?? 'jpg';
  return `${last || 'photo-' + Date.now()}.${extension}`;
}
