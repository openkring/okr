import { each, enforce, omitWhen, staticSuite, test } from 'vest';

import { NAME_LENGTH } from '@okr/shared-constants';
import { HERO_SCENE_LAYERS_MAX, HERO_VARIANTS, HeroScene, HeroSection } from '@okr/shared-models';
import { numberValidations, stringValidations } from '@okr/shared-util-core';

import { baseSectionValidations } from './base-section.validations';
import { factsValidations } from './facts.validations';
import { isSectionCtaUrl } from './section-cta.util';
import { HERO_FOCUSES, HERO_HEIGHTS, HERO_OVERLAY_DARKENING_MAX, HERO_OVERLAY_FONT_SIZES, HERO_OVERLAY_LABEL_LENGTH, HERO_OVERLAY_POSITIONS } from './hero.util';
import { imageStyleValidations, optionalImageSlotValidations } from './image.validations';

/** the heading (accessible name) of the facts side panel; the editor binds its maxLength to this constant */
export const HERO_FACTS_LABEL_LENGTH = NAME_LENGTH;

/** the ranges of the zoom hero's camera settings (spec 1.216); the editor binds [min]/[max] to them */
export const HERO_ZOOM_RANGES = {
  zoom: { min: 1, max: 19 },
  pitch: { min: 0, max: 80 },
  bearing: { min: -180, max: 180 },
} as const;

const HEX_COLOR = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** the «Szene» variant: at most HERO_SCENE_LAYERS_MAX layers, each an optional image slot; colours (when set) valid hex */
function heroSceneValidations(scene: HeroScene | undefined): void {
  omitWhen(!scene, () => {
    test('scene.layers', 'invalidValue', () => {
      enforce((scene?.layers ?? []).length).lessThanOrEquals(HERO_SCENE_LAYERS_MAX);
    });
    (scene?.layers ?? []).forEach((layer, index) => optionalImageSlotValidations(`scene.layers[${index}]`, layer));
    omitWhen(!scene?.colors, () => {
      for (const key of ['background', 'text', 'accent', 'accentText'] as const) {
        test(`scene.colors.${key}`, 'invalidValue', () => {
          enforce(HEX_COLOR.test(scene?.colors?.[key] ?? '')).isTruthy();
        });
      }
    });
  });
}

export const heroSectionValidations = staticSuite((model: HeroSection) => {
  baseSectionValidations(model);

  // logo / hero: ImageConfig — both single slots, both optional on older stored sections.
  optionalImageSlotValidations('logo', model.properties?.logo);
  optionalImageSlotValidations('hero', model.properties?.hero);
  // the side panel (spec 1.214 §5.3): a facts list with its heading, or a picture
  optionalImageSlotValidations('sideImage', model.properties?.sideImage);
  stringValidations('factsLabel', model.properties?.factsLabel ?? '', HERO_FACTS_LABEL_LENGTH);
  factsValidations(model.properties?.facts);
  heroSceneValidations(model.properties?.scene);

  // imageStyle: ImageStyle
  omitWhen(!model.properties?.imageStyle, () => {
    imageStyleValidations(model.properties?.imageStyle);
  });

  // ctas: at most two buttons, each with a label and a safe target (all optional on older sections)
  omitWhen(!model.properties?.ctas?.length, () => {
    test('ctas', 'invalidValue', () => {
      enforce((model.properties?.ctas ?? []).length).lessThanOrEquals(2);
    });
    each(model.properties?.ctas ?? [], (cta, index) => {
      test(`ctas[${index}].label`, 'required', () => {
        enforce(cta?.label?.trim()).isNotEmpty();
      });
      test(`ctas[${index}].url`, 'invalidValue', () => {
        enforce(isSectionCtaUrl(cta?.url ?? '')).isTruthy();
      });
    });
  });

  // overlay / height / focus: all optional — an absent field keeps the classic hero (travel journal, spec 1.154)
  omitWhen(!model.properties?.overlay, () => {
    const overlay = model.properties.overlay;
    numberValidations('overlay.darkening', overlay?.darkening, true, 0, HERO_OVERLAY_DARKENING_MAX);
    stringValidations('overlay.label', overlay?.label, HERO_OVERLAY_LABEL_LENGTH);
    test('overlay.color', 'invalidValue', () => {
      enforce(HEX_COLOR.test(overlay?.color ?? '')).isTruthy();
    });
    test('overlay.position', 'invalidValue', () => {
      enforce((HERO_OVERLAY_POSITIONS as readonly string[]).includes(overlay?.position as string)).isTruthy();
    });
    test('overlay.fontSize', 'invalidValue', () => {
      enforce((HERO_OVERLAY_FONT_SIZES as readonly string[]).includes(overlay?.fontSize as string)).isTruthy();
    });
  });
  omitWhen(model.properties?.height === undefined, () => {
    const height = model.properties.height;
    test('height', 'invalidValue', () => {
      const named = (HERO_HEIGHTS as readonly unknown[]).includes(height);
      enforce(named || (typeof height === 'number' && Number.isInteger(height) && height > 0)).isTruthy();
    });
  });
  omitWhen(!model.properties?.gradient, () => {
    const gradient = model.properties.gradient;
    test('gradient.from', 'invalidValue', () => {
      enforce(HEX_COLOR.test(gradient?.from ?? '')).isTruthy();
    });
    test('gradient.to', 'invalidValue', () => {
      enforce(HEX_COLOR.test(gradient?.to ?? '')).isTruthy();
    });
  });
  omitWhen(model.properties?.focus === undefined, () => {
    test('focus', 'invalidValue', () => {
      enforce((HERO_FOCUSES as readonly unknown[]).includes(model.properties.focus)).isTruthy();
    });
  });

  // variant / zoom (spec 1.216): absent variant = the cover image, no zoom checks. The zoom variant needs its location.
  omitWhen(model.properties?.variant === undefined, () => {
    test('variant', 'invalidValue', () => {
      enforce((HERO_VARIANTS as readonly unknown[]).includes(model.properties?.variant)).isTruthy();
    });
  });
  omitWhen(model.properties?.variant !== 'zoom', () => {
    const zoom = model.properties?.zoom;
    test('zoom.locationKey', 'required', () => {
      enforce(zoom?.locationKey).isNotEmpty();
    });
    test('zoom.latitude', 'invalidValue', () => {
      enforce(typeof zoom?.latitude === 'number' && zoom.latitude >= -90 && zoom.latitude <= 90).isTruthy();
    });
    test('zoom.longitude', 'invalidValue', () => {
      enforce(typeof zoom?.longitude === 'number' && zoom.longitude >= -180 && zoom.longitude <= 180).isTruthy();
    });
    for (const field of ['zoom', 'pitch', 'bearing'] as const) {
      omitWhen(zoom?.[field] === undefined, () => {
        test(`zoom.${field}`, 'invalidValue', () => {
          const v = zoom?.[field];
          enforce(typeof v === 'number' && v >= HERO_ZOOM_RANGES[field].min && v <= HERO_ZOOM_RANGES[field].max).isTruthy();
        });
      });
    }
  });

  // tbd: display: ImageDisplayConfig
  // tbd: action: ImageActionConfig
});
