import { Injector } from '@angular/core';

import { OfflineMapTilesService } from '@okr/travel-journal-data-access';
import type { TrackMapTileSource } from '@okr/mobility-tracker-ui';

/**
 * The maps downloaded on this device, for the tracker's maps. LAZY like track-journal-retry: reached only through
 * `import()`, so the journal never enters the tracker's static graph.
 */
export function readOfflineTiles(injector: Injector): Promise<TrackMapTileSource[]> {
  return injector.get(OfflineMapTilesService).sources();
}
