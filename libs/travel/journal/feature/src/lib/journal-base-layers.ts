import type { RouteBaseLayer } from '@okr/shared-ui';
import type { BaseLayerOption, JournalI18n } from '@okr/travel-journal-util';

/** The i18n label of each base-layer option (phase 4 design §2). */
const LABEL_OF: Record<BaseLayerOption['id'], keyof JournalI18n> = {
  'google-roadmap': 'layer_google_roadmap',
  'google-satellite': 'layer_google_satellite',
  'swisstopo-live': 'layer_swisstopo_live',
  'offline-osm': 'layer_offline_osm',
  'offline-satellite': 'layer_offline_satellite',
  'offline-swisstopo': 'layer_offline_swisstopo',
  world: 'layer_world',
};

/** The options as the route map's `baseLayers`, labelled (read in a computed: the labels are signals). */
export function routeBaseLayers(options: BaseLayerOption[], i18n: JournalI18n): RouteBaseLayer[] {
  return options.map((o) => ({
    id: o.id, label: i18n[LABEL_OF[o.id]](), sources: o.sources, ...(o.googleType ? { googleType: o.googleType } : {}),
    ...(o.underlay ? { underlay: o.underlay } : {}),
  }));
}
