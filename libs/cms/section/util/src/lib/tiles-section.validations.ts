import { each, enforce, omitWhen, staticSuite, test } from 'vest';

import { TILE_LAYOUTS, TILE_SOURCES, TilesSection } from '@okr/shared-models';

import { baseSectionValidations } from './base-section.validations';
import { tilesColumns, TILES_MAX_COLUMNS } from './tiles-config.util';
import { isSectionCtaUrl } from './section-cta.util';

/** Field name of a tile field, so the error note shows under the very tile that is wrong. */
export function tilesItemField(index: number, name: string): string {
  return `tiles.i${index}.${name}`;
}

/** the link line of a group card («mehr …») */
export const TILES_LINK_LABEL_LENGTH = 40;
const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

export const tilesSectionValidations = staticSuite((model: TilesSection) => {
  baseSectionValidations(model);
  const config = model.properties;
  const fromGroups = config?.source === 'groups' || config?.source === 'folders';

  // source and layout are selectors: membership only, absent = the default
  omitWhen(config?.source === undefined, () => {
    test('tiles.source', 'invalidValue', () => {
      enforce((TILE_SOURCES as readonly string[]).includes(config?.source ?? '')).isTruthy();
    });
  });
  omitWhen(config?.layout === undefined, () => {
    test('tiles.layout', 'invalidValue', () => {
      enforce((TILE_LAYOUTS as readonly string[]).includes(config?.layout ?? '')).isTruthy();
    });
  });
  // the collapsed logo strip: a picture is required, its link must be a safe target
  const collapse = config?.collapse;
  omitWhen(!collapse, () => {
    test('tiles.collapse.imageUrl', 'required', () => {
      enforce(collapse?.imageUrl?.trim()).isNotEmpty();
    });
    omitWhen(!collapse?.url?.trim(), () => {
      test('tiles.collapse.url', 'invalidValue', () => {
        enforce(isSectionCtaUrl(collapse?.url ?? '')).isTruthy();
      });
    });
  });
  // the linked title and the section background
  omitWhen(!config?.titleUrl?.trim(), () => {
    test('tiles.titleUrl', 'invalidValue', () => {
      enforce(isSectionCtaUrl(config?.titleUrl ?? '')).isTruthy();
    });
  });
  omitWhen(!config?.background?.trim(), () => {
    test('tiles.background', 'invalidValue', () => {
      enforce(HEX.test(config?.background?.trim() ?? '')).isTruthy();
    });
  });
  omitWhen(!config?.linkLabel, () => {
    test('tiles.linkLabel', 'tooLong', () => {
      enforce((config?.linkLabel ?? '').length).lessThanOrEquals(TILES_LINK_LABEL_LENGTH);
    });
  });

  test('tiles.columns', 'invalidValue', () => {
    // legacy docs lack `columns`: undefined falls back to the default, a set value must be 1-4
    const cols = config?.columns ?? tilesColumns(undefined);
    enforce(Number.isInteger(cols) && cols >= 1 && cols <= TILES_MAX_COLUMNS).isTruthy();
  });

  // with source 'groups' / 'folders' the stored items are not shown, so they never block saving
  each(fromGroups ? [] : config?.items ?? [], (item, i) => {
    omitWhen(!item?.color, () => {
      test(tilesItemField(i, 'color'), 'invalidValue', () => {
        enforce(HEX.test(item?.color ?? '')).isTruthy();
      });
    });
    omitWhen(config?.variant !== 'stat', () => {
      test(tilesItemField(i, 'value'), 'required', () => {
        enforce(item?.value?.trim()).isNotEmpty();
      });
    });
    omitWhen(config?.variant === 'stat', () => {
      test(tilesItemField(i, 'title'), 'required', () => {
        enforce(item?.title?.trim()).isNotEmpty();
      });
    });
    omitWhen(!item?.url?.trim(), () => {
      test(tilesItemField(i, 'url'), 'invalidValue', () => {
        enforce(isSectionCtaUrl(item.url ?? '')).isTruthy();
      });
    });
  });
});
