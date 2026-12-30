import { Capacitor } from '@capacitor/core';

import { OFFLINE_ROOT_DIR, offlineAreaPath } from '@okr/shared-util-core';

/** Cache folder of the files handed to the native share sheet: exports with personal data must not pile up there. */
export const SHARED_FILES_DIR = 'shared-files';

/**
 * Deletes the files handed to the native share sheet. Called a minute after a share, before the next one,
 * at app start (the app may have been closed within that minute) and at logout, not right after a share: the receiving app may still be reading the file. No-op off native; never throws.
 */
export async function clearSharedFiles(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    const { Directory, Filesystem } = await import('@capacitor/filesystem');
    await Filesystem.rmdir({ path: SHARED_FILES_DIR, directory: Directory.Cache, recursive: true });
  } catch {
    // nothing was shared since the last cleanup
  }
}

/**
 * Deletes the offline folder copies of one user in every tenant (`offline/<tenant>/<uid>`).
 * Other users' areas stay. No-op off native; never throws (called from logout).
 */
export async function clearOfflineAreasOfUser(uid: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    const { Directory, Filesystem } = await import('@capacitor/filesystem');
    const { files } = await Filesystem.readdir({ path: OFFLINE_ROOT_DIR, directory: Directory.LibraryNoCloud });
    for (const tenant of files) {
      try {
        await Filesystem.rmdir({
          path: offlineAreaPath(tenant.name, uid),
          directory: Directory.LibraryNoCloud,
          recursive: true
        });
      } catch {
        // tenant has no area for this user
      }
    }
  } catch (e) {
    console.warn('clearOfflineAreasOfUser failed', e);
  }
}
