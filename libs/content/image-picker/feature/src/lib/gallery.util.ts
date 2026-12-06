import { Camera, MediaTypeSelection } from '@capacitor/camera';

import { isPickerCancellation } from '@okr/shared-util-core';

/**
 * Let the user choose photos from the device gallery (iOS / Android apps).
 * @param multiple true: several photos; false: exactly one
 * @returns the chosen photos as files; an empty list when the user cancels
 */
export async function pickGalleryFiles(multiple: boolean): Promise<File[]> {
  let picked;
  try {
    picked = await Camera.chooseFromGallery({
      mediaType: MediaTypeSelection.Photo,
      allowMultipleSelection: multiple,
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
    const response = await fetch(result.webPath);
    const blob = await response.blob();
    files.push(new File([blob], fileNameOf(result.webPath, blob.type), { type: blob.type, lastModified: Date.now() }));
  }
  return files;
}

function fileNameOf(webPath: string, mimeType: string): string {
  const last = decodeURIComponent(webPath.split('?')[0].split('/').pop() ?? '');
  if (/\.[A-Za-z0-9]+$/.test(last)) return last;
  const extension = mimeType.split('/')[1] ?? 'jpg';
  return `${last || 'photo-' + Date.now()}.${extension}`;
}
