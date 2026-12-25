import { Injector } from '@angular/core';

import type { TileSource } from '@okr/shared-ui';
import { OfflineMapTilesService } from '@okr/travel-journal-data-access';

/** The maps downloaded on this device. LAZY: reached only through `import()`, so no page loads the journal for its map. */
export function readOfflineTiles(injector: Injector): Promise<TileSource[]> {
  return injector.get(OfflineMapTilesService).sources();
}
