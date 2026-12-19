import { TemplateRef } from '@angular/core';

import { HeroOverlayText } from '@okr/cms-section-util';
import { SectionModel } from '@okr/shared-models';
import { MapView, RouteBaseLayer, RoutePin } from '@okr/shared-ui';

/**
 * What the travel journal hands the section editor besides the section (spec 1.233): data the canvases need and the
 * CMS cannot know. Only a type: the cms libs do not depend on the journal, which fills it in.
 */
export interface JournalEditContext {
  /** the frame text of a photo that is not here yet (the story page's note) */
  missingPhoto: string;
  overlayText?: HeroOverlayText;
  chipIcon?: { chip: string; name: string; set: string };
  /** read in a computed, so that new tiles and pins show at once */
  map?: () => JournalMapContext;
  /** map: the viewport copyright of a Google layer; '' offline. Beside `map`, whose result is compared by value. */
  googleAttribution?: (view: MapView['bounds'], zoom: number, type: NonNullable<RouteBaseLayer['googleType']>) => Promise<string>;
  /** map: Google tiles failed (the session may have expired); renewed tiles come back through `map` */
  googleTileError?: (type: NonNullable<RouteBaseLayer['googleType']>) => void;
  /** video: draws the clips of the section it gets */
  clipsPreview?: TemplateRef<{ $implicit: SectionModel }>;
}

export interface JournalMapContext {
  center?: [number, number];
  pins: RoutePin[];
  route: [number, number][]; // always the whole route; the editor hides it when showRoute is off
  baseLayers: RouteBaseLayer[];
  fallbackBaseId?: string;
  layerSwitch: string;
  noPosition: string;
}
