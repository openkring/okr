import { HERO_SCENE_LAYERS_MAX, HeroConfig, HeroOverlay, HeroScene, HeroSceneColors, ImageConfig, SectionFact } from '@okr/shared-models';

/** typing limit of the free label chip on the hero overlay (used by the Vest suite and the form field) */
export const HERO_OVERLAY_LABEL_LENGTH = 40;
/** the darkening behind the overlay text: 0 = none, above 80 % the photo is no longer recognisable */
export const HERO_OVERLAY_DARKENING_MAX = 80;

export const HERO_HEIGHTS = ['S', 'M', 'L', 'full'] as const;
export const HERO_FOCUSES = ['center', 'top', 'bottom'] as const;
export const HERO_OVERLAY_POSITIONS = ['bottom-left', 'bottom-center', 'center', 'top-left'] as const;
export const HERO_OVERLAY_FONT_SIZES = ['S', 'M', 'L'] as const;

/** the lines a footprint passes to the hero overlay (travel journal); an empty string hides that line */
export interface HeroOverlayText {
  title: string;
  subtitle: string;
  coords: string;
  weather: string;
}

/** the hero's min-height as it has always been when `height` is not set */
const HERO_HEIGHT_DEFAULT = 'min(700px, 60vh)';

/** CSS length of the hero container; an absent (or unusable) height keeps today's rendering */
export function heroHeightCss(height: HeroConfig['height']): string {
  switch (height) {
    case 'S': return '35vh';
    case 'M': return '50vh';
    case 'L': return '70vh';
    case 'full': return '100vh';
    default:
      return typeof height === 'number' && Number.isFinite(height) && height > 0 ? `${height}px` : HERO_HEIGHT_DEFAULT;
  }
}

/** imgix parameters that crop the hero image to its box around the focus; '' when no focus is set */
export function heroImgixParams(config: HeroConfig): string {
  switch (config.focus) {
    case 'center': return 'fit=crop&crop=focalpoint';
    case 'top': return 'fit=crop&crop=top';
    case 'bottom': return 'fit=crop&crop=bottom';
    default: return '';
  }
}

/** CSS `object-position` for the same focus: the offline (local file, no imgix) crop */
export function heroObjectPosition(focus: HeroConfig['focus']): string {
  switch (focus) {
    case 'top': return 'center top';
    case 'bottom': return 'center bottom';
    default: return 'center';
  }
}

const FONT_SIZE: Record<HeroOverlay['fontSize'], string> = { S: '1.4rem', M: '2rem', L: '2.8rem' };

/** CSS of the overlay layer: where the text sits, its colour and size, and the darkening gradient behind it */
export function heroOverlayCss(overlay: HeroOverlay): Record<string, string> {
  const alpha = Math.min(Math.max(overlay.darkening, 0), HERO_OVERLAY_DARKENING_MAX) / 100;
  const dark = `rgba(0, 0, 0, ${alpha})`;
  const clear = 'rgba(0, 0, 0, 0)';
  let align = 'flex-start';
  let justify = 'flex-end';
  let textAlign = 'left';
  let direction = 'to top';
  switch (overlay.position) {
    case 'bottom-center': align = 'center'; textAlign = 'center'; break;
    case 'center': align = 'center'; justify = 'center'; textAlign = 'center'; direction = ''; break;
    case 'top-left': justify = 'flex-start'; direction = 'to bottom'; break;
  }
  const background = alpha === 0 ? 'none'
    : direction === '' ? `linear-gradient(${dark}, ${dark})`
    : `linear-gradient(${direction}, ${dark}, ${clear} 70%)`;
  return {
    'align-items': align,
    'justify-content': justify,
    'text-align': textAlign,
    'color': overlay.color,
    'font-size': FONT_SIZE[overlay.fontSize] ?? FONT_SIZE.M,
    'background': background,
  };
}

/**
 * The hero config with a new facts list. An emptied list is removed together with its heading
 * (factsLabel and its translations), so the stored section holds neither empty `facts` nor an orphan label.
 */
export function withHeroFacts(config: HeroConfig, facts: SectionFact[]): HeroConfig {
  if (facts.length > 0) return { ...config, facts };
  const next = { ...config };
  delete next.facts;
  delete next.factsLabel;
  delete next.factsLabelI18n;
  return next;
}

const SCENE_HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const SCENE_COLOR_KEYS = ['background', 'text', 'accent', 'accentText'] as const;

/**
 * The usable scene of a hero: undefined unless at least one layer has a url; the layers are capped at
 * HERO_SCENE_LAYERS_MAX; the colours are kept only when all four are valid hex colours.
 */
export function heroSceneOf(config: HeroConfig | undefined): HeroScene | undefined {
  const scene = config?.scene;
  if (!scene || !Array.isArray(scene.layers)) return undefined;
  if (!scene.layers.some((l) => !!l?.url)) return undefined;
  const c = scene.colors;
  const valid = !!c && SCENE_COLOR_KEYS.every((k) => typeof c[k] === 'string' && SCENE_HEX.test(c[k]));
  return { layers: scene.layers.slice(0, HERO_SCENE_LAYERS_MAX), ...(valid ? { colors: c } : {}) };
}

/** The hero config with a new scene; the key is removed for undefined or a scene without layer and colours. */
export function withHeroScene(config: HeroConfig, scene: HeroScene | undefined): HeroConfig {
  if (scene && (scene.layers.length > 0 || scene.colors)) return { ...config, scene };
  const next = { ...config };
  delete next.scene;
  return next;
}

/** The colours the editor offers when the user first touches one of the four (the template's own palette). */
export const HERO_SCENE_DEFAULT_COLORS: HeroSceneColors = { background: '#272e1b', text: '#f0fae1', accent: '#8ed698', accentText: '#0d1f10' };

/**
 * The hero config with new scene layers. The colours stay; with no layer left the whole scene goes (no colours linger).
 * The layers are capped at HERO_SCENE_LAYERS_MAX.
 */
export function withHeroSceneLayers(config: HeroConfig, layers: ImageConfig[]): HeroConfig {
  if (layers.length === 0) return withHeroScene(config, undefined);
  const colors = config.scene?.colors;
  return withHeroScene(config, { layers: layers.slice(0, HERO_SCENE_LAYERS_MAX), ...(colors ? { colors } : {}) });
}

/**
 * The hero config with one scene colour changed. The colours are all or none: the first change writes all four defaults,
 * then applies the change. Without a layer there is no scene, so nothing changes.
 */
export function withHeroSceneColor(config: HeroConfig, key: keyof HeroSceneColors, value: string): HeroConfig {
  const scene = config.scene;
  if (!scene || scene.layers.length === 0) return config;
  return withHeroScene(config, { ...scene, colors: { ...HERO_SCENE_DEFAULT_COLORS, ...(scene.colors ?? {}), [key]: value } });
}

/**
 * The hero config with a new focus, as the travel journal stores it: «Mitte» is the rendering without a focus, so it removes the
 * key (the change log writes `null`) and the author can go back to the centre.
 */
export function withHeroFocus(config: HeroConfig, focus: NonNullable<HeroConfig['focus']>): HeroConfig {
  if (focus !== 'center') return { ...config, focus };
  const next = { ...config };
  delete next.focus;
  return next;
}

const JOURNAL_HERO_PART_FIELDS: Record<'cover' | 'overlay', readonly string[]> = {
  cover: ['hero', 'height', 'focus'],
  overlay: ['overlay'],
};

/** The properties the hero panel edits for a part of a travel journal hero; together those of `journalModeSectionFields('hero')`. */
export function journalHeroFieldsOf(part: 'cover' | 'overlay'): string[] {
  return [...JOURNAL_HERO_PART_FIELDS[part]];
}
