import { inject, Injectable } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';

import {
  DownloadedLayer, downloadedTileSources, entityStateKey, isUsable, journalsOf, JournalTileSource, materialize, offlineAreaKey, parseMapAreas,
  parseOfflineLayer, viewOf,
} from '@okr/travel-journal-util';

import { JournalDb } from './journal-db';

/**
 * The maps downloaded on this device («Offline-Karten verwalten» in the travel journal) as tile sources, for the maps of
 * other features. Reads the journal's database without loading its store, afresh on every call: a download may have
 * finished meanwhile. Empty in the browser, without downloads and on any error — a map never fails over its underlay.
 */
@Injectable({ providedIn: 'root' })
export class OfflineMapTilesService {
  private readonly db = inject(JournalDb);

  public async sources(): Promise<JournalTileSource[]> {
    if (!Capacitor.isNativePlatform()) return [];
    try {
      const downloads = await this.downloads();
      if (downloads.length === 0) return [];
      const { uri } = await Filesystem.getUri({ directory: Directory.Documents, path: '' });
      return downloadedTileSources(downloads, Capacitor.convertFileSrc(`${uri.replace(/\/$/, '')}/tiles`));
    } catch (error) {
      console.warn('OfflineMapTilesService.sources', error);
      return [];
    }
  }

  private async downloads(): Promise<DownloadedLayer[]> {
    const state = materialize(await this.db.listChanges());
    const downloads: DownloadedLayer[] = [];
    for (const journal of journalsOf(state)) {
      for (const area of parseMapAreas(viewOf(state[entityStateKey('journal', journal.key)])?.['mapAreas'])) {
        for (const { kind, maxZoom } of area.layers) {
          const status = parseOfflineLayer(await this.db.getMeta(offlineAreaKey(journal.key, area.id, kind)));
          // a download still running (or interrupted) counts by what it has, like in the journal
          if (isUsable(status.state === 'loading' ? { ...status, state: 'partial' } : status)) downloads.push({ area, kind, maxZoom });
        }
      }
    }
    return downloads;
  }
}
