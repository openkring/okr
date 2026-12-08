import { each, enforce, omitWhen, staticSuite, test } from 'vest';

import { ButtonAction, IMAGEMAP_COLUMN_TYPES, IMAGEMAP_LAYOUTS, IMAGEMAP_PANELS, IMAGEMAP_SHAPES, ImageMapSection } from '@okr/shared-models';

import { baseSectionValidations } from './base-section.validations';
import { hasValidCoords, imageMapActionNeedsUrl, isImageMapBrowseUrl, isImageMapNavigateUrl } from './imagemap.util';

/** Field name of an area field, so the error note stands under the very area that is wrong. */
export function imageMapAreaField(index: number, name: string): string {
  return `imagemap.a${index}.${name}`;
}

/** Field name of a column field. */
export function imageMapColumnField(index: number, name: string): string {
  return `imagemap.c${index}.${name}`;
}

/** The index of the area an error belongs to; undefined for any other error. */
export function imageMapAreaIndex(field: string): number | undefined {
  const match = /^imagemap\.a(\d+)\./.exec(field);
  return match ? Number(match[1]) : undefined;
}

const PFX = '@cms/section/feature.imagemap.error.';

export const IMAGEMAP_LABEL_LENGTH = 100;
export const IMAGEMAP_CAPTION_LENGTH = 2000;
export const IMAGEMAP_HINT_LENGTH = 300;

/** Spec 1.205 §6.4. */
export const imageMapSectionValidations = staticSuite((model: ImageMapSection) => {
  baseSectionValidations(model);
  const config = model.properties;

  test('imagemap.image', 'required', () => {
    enforce(config?.image?.url?.trim() ?? '').isNotEmpty();
  });
  omitWhen(config?.panel === undefined, () => {
    test('imagemap.panel', 'invalidValue', () => {
      enforce((IMAGEMAP_PANELS as readonly string[]).includes(config?.panel ?? '')).isTruthy();
    });
  });
  omitWhen(config?.layout === undefined, () => {
    test('imagemap.layout', 'invalidValue', () => {
      enforce((IMAGEMAP_LAYOUTS as readonly string[]).includes(config?.layout ?? '')).isTruthy();
    });
  });
  omitWhen(config?.imageWidth === undefined, () => {
    test('imagemap.imageWidth', 'invalidValue', () => {
      const w = config?.imageWidth ?? 0;
      enforce(Number.isFinite(w) && w >= 20 && w <= 80).isTruthy();
    });
  });
  omitWhen(config?.highlightOpacity === undefined, () => {
    test('imagemap.highlightOpacity', 'invalidValue', () => {
      const o = config?.highlightOpacity ?? 0;
      enforce(Number.isFinite(o) && o >= 0 && o <= 1).isTruthy();
    });
  });
  test('imagemap.hint', 'tooLong', () => {
    enforce((config?.hint ?? '').length).lessThanOrEquals(IMAGEMAP_HINT_LENGTH);
  });

  const areas = config?.areas ?? [];
  const labels = areas.map((a) => (a?.label ?? '').trim().toLowerCase());
  each(areas, (area, index) => {
    test(imageMapAreaField(index, 'label'), 'required', () => {
      enforce(area?.label?.trim() ?? '').isNotEmpty();
    });
    test(imageMapAreaField(index, 'label'), 'tooLong', () => {
      enforce((area?.label ?? '').length).lessThanOrEquals(IMAGEMAP_LABEL_LENGTH);
    });
    omitWhen(!labels[index], () => {
      test(imageMapAreaField(index, 'label'), PFX + 'duplicateLabel', () => {
        enforce(labels.indexOf(labels[index]) === index).isTruthy();
      });
    });
    test(imageMapAreaField(index, 'shape'), 'invalidValue', () => {
      enforce((IMAGEMAP_SHAPES as readonly string[]).includes(area?.shape ?? '')).isTruthy();
    });
    test(imageMapAreaField(index, 'coords'), PFX + 'invalidCoords', () => {
      enforce(!!area && hasValidCoords(area)).isTruthy();
    });
    test(imageMapAreaField(index, 'caption'), 'tooLong', () => {
      enforce((area?.caption ?? '').length).lessThanOrEquals(IMAGEMAP_CAPTION_LENGTH);
    });
    const type = area?.action?.type;
    const url = area?.action?.url?.trim() ?? '';
    omitWhen(!imageMapActionNeedsUrl(type), () => {
      test(imageMapAreaField(index, 'url'), 'required', () => {
        enforce(url).isNotEmpty();
      });
    });
    omitWhen(type !== ButtonAction.Browse || !url, () => {
      test(imageMapAreaField(index, 'url'), PFX + 'browseUrl', () => {
        enforce(isImageMapBrowseUrl(url)).isTruthy();
      });
    });
    omitWhen(type !== ButtonAction.Navigate || !url, () => {
      test(imageMapAreaField(index, 'url'), PFX + 'navigateUrl', () => {
        enforce(isImageMapNavigateUrl(url)).isTruthy();
      });
    });
    omitWhen(config?.panel !== 'image' || (type !== undefined && type !== ButtonAction.None), () => {
      test(imageMapAreaField(index, 'image'), 'required', () => {
        enforce(area?.image?.url?.trim() ?? '').isNotEmpty();
      });
    });
  });

  const keys = (config?.columns ?? []).map((c) => (c?.key ?? '').trim());
  each(config?.columns ?? [], (column, index) => {
    test(imageMapColumnField(index, 'label'), 'required', () => {
      enforce(column?.label?.trim() ?? '').isNotEmpty();
    });
    test(imageMapColumnField(index, 'key'), 'required', () => {
      enforce(keys[index]).isNotEmpty();
    });
    omitWhen(!keys[index], () => {
      test(imageMapColumnField(index, 'key'), PFX + 'duplicateKey', () => {
        enforce(keys.indexOf(keys[index]) === index).isTruthy();
      });
    });
    test(imageMapColumnField(index, 'type'), 'invalidValue', () => {
      enforce((IMAGEMAP_COLUMN_TYPES as readonly string[]).includes(column?.type ?? '')).isTruthy();
    });
  });
});
