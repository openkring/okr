import { InjectionToken } from '@angular/core';
import { Capacitor } from '@capacitor/core';

import { OFFLINE_ROOT_DIR } from '@okr/shared-util-core';

export type OfflineConnection = 'wifi' | 'cellular' | 'none' | 'unknown';

/**
 * Port to the device file system, network and app lifecycle used by the offline folder sync.
 * `area` is the relative path from offlineAreaPath(tenantId, uid), `file` is relative to it.
 * All files live in Directory.LibraryNoCloud (never backed up to iCloud).
 */
export interface OfflineFileStore {
  appId(): Promise<string | undefined>;
  readText(area: string, file: string): Promise<string | undefined>;
  writeText(area: string, file: string, text: string): Promise<void>;
  /** Downloads to `<file>.part` in the cache directory, then moves it into the area. Returns the stored byte count. Throws when not stored. */
  download(url: string, area: string, file: string): Promise<number>;
  /** A missing file is not an error. */
  remove(area: string, file: string): Promise<void>;
  /** Names of the files in `dir` (relative to the area); a missing directory yields []. */
  list(area: string, dir: string): Promise<string[]>;
  uri(area: string, file: string): Promise<string>;
  freeBytes(): Promise<number>;
  connection(): Promise<OfflineConnection>;
  onConnectionChange(cb: (c: OfflineConnection) => void): () => void;
  onResume(cb: () => void): () => void;
}

function toConnection(connected: boolean, type: string): OfflineConnection {
  if (!connected) return 'none';
  return type === 'wifi' || type === 'cellular' || type === 'none' ? type : 'unknown';
}

function join(area: string, file: string): string {
  return `${area}/${file}`;
}

/** Capacitor adapter. Plugins are imported inside each method to keep the start bundle light. */
export class CapacitorOfflineFileStore implements OfflineFileStore {
  public async appId(): Promise<string | undefined> {
    try {
      const { App } = await import('@capacitor/app');
      return (await App.getInfo()).id;
    } catch {
      return undefined;
    }
  }

  public async readText(area: string, file: string): Promise<string | undefined> {
    const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem');
    try {
      const res = await Filesystem.readFile({
        path: join(area, file),
        directory: Directory.LibraryNoCloud,
        encoding: Encoding.UTF8,
      });
      return typeof res.data === 'string' ? res.data : await res.data.text();
    } catch {
      return undefined;
    }
  }

  public async writeText(area: string, file: string, text: string): Promise<void> {
    const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem');
    await Filesystem.writeFile({
      path: join(area, file),
      directory: Directory.LibraryNoCloud,
      encoding: Encoding.UTF8,
      data: text,
      recursive: true,
    });
  }

  public async download(url: string, area: string, file: string): Promise<number> {
    const { Filesystem, Directory } = await import('@capacitor/filesystem');
    const directory = Directory.LibraryNoCloud;
    const finalPath = join(area, file);
    const partPath = `${finalPath}.part`;
    try {
      // downloadFile() does not know LibraryNoCloud: iOS writes to Documents without an error, Android refuses.
      // Every other call does, so the file is loaded into the cache and moved from there.
      await Filesystem.downloadFile({ url, path: partPath, directory: Directory.Cache, recursive: true });
      try {
        // rename() does not create the target directory
        await Filesystem.mkdir({ path: finalPath.slice(0, finalPath.lastIndexOf('/')), directory, recursive: true });
      } catch {
        // exists already
      }
      try {
        await Filesystem.deleteFile({ path: finalPath, directory });
      } catch {
        // no previous copy
      }
      await Filesystem.rename({ from: partPath, to: finalPath, directory: Directory.Cache, toDirectory: directory });
      const stat = await Filesystem.stat({ path: finalPath, directory });
      return stat.size;
    } catch (e) {
      try {
        await Filesystem.deleteFile({ path: partPath, directory: Directory.Cache });
      } catch {
        // best effort
      }
      throw e;
    }
  }

  public async remove(area: string, file: string): Promise<void> {
    const { Filesystem, Directory } = await import('@capacitor/filesystem');
    try {
      await Filesystem.deleteFile({ path: join(area, file), directory: Directory.LibraryNoCloud });
    } catch {
      // missing file is fine
    }
  }

  public async list(area: string, dir: string): Promise<string[]> {
    const { Filesystem, Directory } = await import('@capacitor/filesystem');
    try {
      const res = await Filesystem.readdir({ path: join(area, dir), directory: Directory.LibraryNoCloud });
      return res.files.filter((f) => f.type === 'file').map((f) => f.name);
    } catch {
      return [];
    }
  }

  public async uri(area: string, file: string): Promise<string> {
    const { Filesystem, Directory } = await import('@capacitor/filesystem');
    const res = await Filesystem.getUri({ path: join(area, file), directory: Directory.LibraryNoCloud });
    return res.uri;
  }

  public async freeBytes(): Promise<number> {
    try {
      const { Device } = await import('@capacitor/device');
      // realDiskFree/diskFree are not in the @capacitor/device 8 typings; read defensively.
      const info = (await Device.getInfo()) as unknown as { realDiskFree?: number; diskFree?: number };
      const free = info.realDiskFree ?? info.diskFree;
      if (typeof free === 'number' && free > 0) return free;
    } catch {
      // fall through
    }
    try {
      const est = await navigator.storage?.estimate?.();
      if (est?.quota !== undefined && est.usage !== undefined) return Math.max(0, est.quota - est.usage);
    } catch {
      // fall through
    }
    return 0;
  }

  public async connection(): Promise<OfflineConnection> {
    const { Network } = await import('@capacitor/network');
    const s = await Network.getStatus();
    return toConnection(s.connected, s.connectionType);
  }

  public onConnectionChange(cb: (c: OfflineConnection) => void): () => void {
    const handle = import('@capacitor/network').then(({ Network }) =>
      Network.addListener('networkStatusChange', (s) => cb(toConnection(s.connected, s.connectionType))),
    );
    return () => void handle.then((h) => h.remove()).catch(() => undefined);
  }

  public onResume(cb: () => void): () => void {
    const handle = import('@capacitor/app').then(({ App }) => App.addListener('resume', () => cb()));
    return () => void handle.then((h) => h.remove()).catch(() => undefined);
  }
}

/**
 * Until 2026-12-27 every download landed in Documents on iOS (see `download`) and stayed there as `offline/…/*.part`,
 * inside the iCloud backup and out of reach of the logout wipe. Nothing else uses that directory. Never throws.
 */
export async function removeMisplacedDownloads(): Promise<void> {
  if (Capacitor.getPlatform() !== 'ios') return;
  try {
    const { Filesystem, Directory } = await import('@capacitor/filesystem');
    await Filesystem.rmdir({ path: OFFLINE_ROOT_DIR, directory: Directory.Documents, recursive: true });
  } catch {
    // nothing left behind
  }
}

export const OFFLINE_FILE_STORE = new InjectionToken<OfflineFileStore>('OFFLINE_FILE_STORE', {
  providedIn: 'root',
  factory: () => new CapacitorOfflineFileStore(),
});
