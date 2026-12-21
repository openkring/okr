/** Root directory (below the app's data directory) of everything stored for offline use. */
export const OFFLINE_ROOT_DIR = 'offline';

/** Directory of one user's offline files within one tenant: `offline/<tenantId>/<uid>`. */
export function offlineAreaPath(tenantId: string, uid: string): string {
  return `${OFFLINE_ROOT_DIR}/${tenantId}/${uid}`;
}
