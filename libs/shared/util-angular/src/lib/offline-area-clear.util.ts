import { Capacitor } from '@capacitor/core';

import { OFFLINE_ROOT_DIR, offlineAreaPath } from '@okr/shared-util-core';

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
