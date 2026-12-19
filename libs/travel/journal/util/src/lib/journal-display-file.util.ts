import { isVideoFile } from './journal-video.util';
import { photoFileName } from './journal-sync.util';
import { ImageView } from './journal-view.util';

export interface DisplayableFileInput {
  native: boolean;
  /** the device path of the file (`journals/<jk>/<uuid>-2048.jpg`) */
  path: string | undefined;
  /** iPad: the files of the active journal that are on this device (`presentFiles` of the store) */
  present: Record<string, true>;
  /** browser: the file is signed but not in the bucket yet (`JournalFileUrlService.isMissing`) */
  markedMissing: boolean;
}

/**
 * Whether a journal file can be drawn here. A file url is built whether the file exists or not, so this decides:
 * on the iPad the file must be on the device; in the browser it must not be known to be missing (not uploaded yet).
 */
export function displayableFile(input: DisplayableFileInput): boolean {
  if (!input.path) return false;
  return input.native ? input.present[photoFileName(input.path)] === true : !input.markedMissing;
}

/** The files the iPad checks for presence: every 2048 px photo (what the editor draws) and every clip. */
export function filesToCheckOnDevice(images: Map<string, ImageView>): string[] {
  const files = new Set<string>();
  for (const image of images.values()) {
    for (const path of [image.path2048, image.videoPath ?? '']) {
      const file = photoFileName(path);
      if (file !== '' && (isVideoFile(file) || path === image.path2048)) files.add(file);
    }
  }
  return [...files];
}
