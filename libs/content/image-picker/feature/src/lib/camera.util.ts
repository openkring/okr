import { isPickerCancellation } from '@okr/shared-util-core';

import { fileFromWebPath } from './gallery.util';

/**
 * Take a photo with the device camera (iOS / Android apps).
 * `@capacitor/camera` is imported on demand, so it stays out of the eager bundle.
 * @returns the photo as a one-element list; an empty list when the user cancels
 */
export async function takeCameraPhoto(): Promise<File[]> {
  const { Camera, CameraResultType, CameraSource } = await import('@capacitor/camera');
  let photo;
  try {
    photo = await Camera.getPhoto({ source: CameraSource.Camera, resultType: CameraResultType.Uri, quality: 90 });
  } catch (ex) {
    // cancelling the camera is normal control flow, not an error
    if (isPickerCancellation(ex)) return [];
    throw ex;
  }
  return photo.webPath ? [await fileFromWebPath(photo.webPath)] : [];
}
