import { captureException } from '@sentry/angular';
import type { FirebaseStorage } from 'firebase/storage';

/**
 * Download URL of a legacy video's mp4 rendering, or undefined when it cannot be resolved.
 *
 * The failure is reported to Sentry here because the viewers only show a message: nothing reaches
 * Angular's error handler, so no ticket would ever be filed. The path is attached on purpose — it is
 * a derived rendering under the album prefix, not member content, and identifies the failed video.
 */
export async function getStorageVideoUrl(loadStorage: () => Promise<FirebaseStorage>, storagePath: string): Promise<string | undefined> {
  try {
    const { getDownloadURL, ref } = await import('firebase/storage');
    return await getDownloadURL(ref(await loadStorage(), storagePath));
  } catch (ex) {
    captureException(ex, {
      tags: { albumVideo: 'download-url-failed' },
      extra: { storagePath },
    });
    return undefined;
  }
}
