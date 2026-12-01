import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';
import { Platform } from '@ionic/angular';

import { isPickerCancellation } from '@okr/shared-util-core';

import { readAsFile } from '@okr/avatar-util';

/**
 * Select a photo from the camera or the photo library.
 * @returns the image taken or selected
 */
export async function pickPhoto(platform: Platform): Promise<File | undefined> {
  let photo;
  try {
    photo = await Camera.getPhoto({
      quality: 90,
      allowEditing: false,
      resultType: CameraResultType.Uri,
      source: platform.is('mobile') ? CameraSource.Prompt : CameraSource.Photos,
    });
  } catch (ex) {
    // user cancelling the picker is normal control flow, not an error
    if (isPickerCancellation(ex)) return undefined;
    throw ex;
  }
  return await readAsFile(photo, platform);
}
