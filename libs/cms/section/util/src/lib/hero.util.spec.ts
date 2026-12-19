import { describe, expect, it } from 'vitest';
import { HERO_OVERLAY_DEFAULT, HERO_SCENE_LAYERS_MAX, HERO_SECTION_SHAPE, HeroConfig, HeroScene } from '@okr/shared-models';

import { heroHeightCss, heroImgixParams, heroObjectPosition, heroOverlayCss, heroSceneOf, journalHeroFieldsOf, withHeroFacts, withHeroFocus, withHeroScene, withHeroSceneColor, withHeroSceneLayers, HERO_SCENE_DEFAULT_COLORS } from './hero.util';
import { journalModeSectionFields } from './journal-mode.util';

const config = (over: Partial<HeroConfig> = {}): HeroConfig => ({ ...HERO_SECTION_SHAPE.properties, ...over });

describe('heroHeightCss', () => {
  it('keeps today\'s height when unset', () => expect(heroHeightCss(undefined)).toBe('min(700px, 60vh)'));
  it.each([['S', '35vh'], ['M', '50vh'], ['L', '70vh'], ['full', '100vh']] as const)('%s', (h, css) => {
    expect(heroHeightCss(h)).toBe(css);
  });
  it('turns a number into px', () => expect(heroHeightCss(420)).toBe('420px'));
  it('falls back for an unusable number', () => {
    expect(heroHeightCss(0)).toBe('min(700px, 60vh)');
    expect(heroHeightCss(-5)).toBe('min(700px, 60vh)');
  });
});

describe('heroImgixParams', () => {
  it('is empty without a focus', () => expect(heroImgixParams(config())).toBe(''));
  it('crops around the focal point for center', () => expect(heroImgixParams(config({ focus: 'center' }))).toBe('fit=crop&crop=focalpoint'));
  it('crops to the top', () => expect(heroImgixParams(config({ focus: 'top' }))).toBe('fit=crop&crop=top'));
  it('crops to the bottom', () => expect(heroImgixParams(config({ focus: 'bottom' }))).toBe('fit=crop&crop=bottom'));
});

describe('heroObjectPosition', () => {
  it('maps the focus for the offline crop', () => {
    expect(heroObjectPosition(undefined)).toBe('center');
    expect(heroObjectPosition('center')).toBe('center');
    expect(heroObjectPosition('top')).toBe('center top');
    expect(heroObjectPosition('bottom')).toBe('center bottom');
  });
});

describe('heroOverlayCss', () => {
  it('draws no gradient at darkening 0', () => {
    expect(heroOverlayCss({ ...HERO_OVERLAY_DEFAULT, darkening: 0 })['background']).toBe('none');
  });
  it('uses darkening / 100 as the gradient alpha', () => {
    expect(heroOverlayCss({ ...HERO_OVERLAY_DEFAULT, darkening: 80 })['background']).toContain('rgba(0, 0, 0, 0.8)');
    expect(heroOverlayCss({ ...HERO_OVERLAY_DEFAULT, darkening: 40 })['background']).toContain('rgba(0, 0, 0, 0.4)');
  });
  it('clamps darkening above 80', () => {
    expect(heroOverlayCss({ ...HERO_OVERLAY_DEFAULT, darkening: 100 })['background']).toContain('0.8)');
  });
  it('places the text by position', () => {
    expect(heroOverlayCss({ ...HERO_OVERLAY_DEFAULT, position: 'bottom-left' })).toMatchObject({ 'justify-content': 'flex-end', 'align-items': 'flex-start', 'text-align': 'left' });
    expect(heroOverlayCss({ ...HERO_OVERLAY_DEFAULT, position: 'bottom-center' })).toMatchObject({ 'justify-content': 'flex-end', 'align-items': 'center' });
    expect(heroOverlayCss({ ...HERO_OVERLAY_DEFAULT, position: 'center' })).toMatchObject({ 'justify-content': 'center', 'align-items': 'center' });
    expect(heroOverlayCss({ ...HERO_OVERLAY_DEFAULT, position: 'top-left' })).toMatchObject({ 'justify-content': 'flex-start', 'align-items': 'flex-start' });
  });
  it('carries colour and font size', () => {
    expect(heroOverlayCss({ ...HERO_OVERLAY_DEFAULT, color: '#ff0000', fontSize: 'L' })).toMatchObject({ color: '#ff0000', 'font-size': '2.8rem' });
  });
});

describe('withHeroFocus', () => {
  const hero = config();
  it('«Mitte» removes the focus', () => expect('focus' in withHeroFocus({ ...hero, focus: 'top' }, 'center')).toBe(false));
  it('another focus is stored', () => expect(withHeroFocus(hero, 'bottom').focus).toBe('bottom'));
  it('does not mutate', () => {
    const before: HeroConfig = { ...hero, focus: 'top' };
    withHeroFocus(before, 'center');
    expect(before.focus).toBe('top');
  });
});

describe('journalHeroFieldsOf', () => {
  it('the parts show exactly the journal fields', () =>
    expect([...journalHeroFieldsOf('cover'), ...journalHeroFieldsOf('overlay')].sort()).toEqual(journalModeSectionFields('hero').sort()));
});

describe('withHeroFacts', () => {
  const base = HERO_SECTION_SHAPE.properties as HeroConfig;

  it('stores a non-empty list and keeps its heading', () => {
    const facts = [{ label: 'Gegründet', value: '2001' }];
    const next = withHeroFacts({ ...base, factsLabel: 'Fakten' }, facts);
    expect(next.facts).toEqual(facts);
    expect(next.factsLabel).toBe('Fakten');
  });

  it('removes an emptied list together with its heading and its translations', () => {
    const next = withHeroFacts({ ...base, facts: [{ label: 'a', value: 'b' }], factsLabel: 'Fakten', factsLabelI18n: { en: 'Facts' } }, []);
    expect('facts' in next).toBe(false);
    expect('factsLabel' in next).toBe(false);
    expect('factsLabelI18n' in next).toBe(false);
  });
});

describe('heroSceneOf / withHeroScene (Szene)', () => {
  const layer = (url: string) => ({ ...HERO_SECTION_SHAPE.properties.hero, url });
  const colors = { background: '#102030', text: '#ffffff', accent: '#ff0', accentText: '#000' };

  it('is undefined without a scene or without a layer url', () => {
    expect(heroSceneOf(undefined)).toBeUndefined();
    expect(heroSceneOf(config())).toBeUndefined();
    expect(heroSceneOf(config({ scene: { layers: [layer(''), layer('')] } }))).toBeUndefined();
  });

  it('keeps the scene with at least one layer url and caps the layers', () => {
    const scene: HeroScene = { layers: Array.from({ length: 5 }, (_, i) => layer(`a/${i}.svg`)) };
    expect(HERO_SCENE_LAYERS_MAX).toBe(4);
    expect(heroSceneOf(config({ scene }))?.layers.length).toBe(4);
  });

  it('keeps the colours only when all four are valid hex', () => {
    expect(heroSceneOf(config({ scene: { layers: [layer('a.svg')], colors } }))?.colors).toEqual(colors);
    expect(heroSceneOf(config({ scene: { layers: [layer('a.svg')], colors: { ...colors, text: '#12' } } }))?.colors).toBeUndefined();
  });

  it('withHeroScene removes the key for undefined and for an empty scene', () => {
    const cfg = config({ scene: { layers: [layer('a.svg')] } });
    expect('scene' in withHeroScene(cfg, undefined)).toBe(false);
    expect('scene' in withHeroScene(cfg, { layers: [] })).toBe(false);
    expect(withHeroScene(config(), { layers: [layer('a.svg')] }).scene?.layers.length).toBe(1);
    expect(withHeroScene(config(), { layers: [], colors }).scene?.colors).toEqual(colors);
  });
});

describe('withHeroSceneLayers / withHeroSceneColor (editor)', () => {
  const layer = (url: string) => ({ ...HERO_SECTION_SHAPE.properties.hero, url });

  it('removes the scene with its colours when the last layer goes', () => {
    const cfg = config({ scene: { layers: [layer('a.svg')], colors: HERO_SCENE_DEFAULT_COLORS } });
    expect('scene' in withHeroSceneLayers(cfg, [])).toBe(false);
  });

  it('keeps the colours while layers change and caps the layers', () => {
    const cfg = config({ scene: { layers: [layer('a.svg')], colors: HERO_SCENE_DEFAULT_COLORS } });
    const next = withHeroSceneLayers(cfg, Array.from({ length: 6 }, (_, i) => layer(`${i}.svg`)));
    expect(next.scene?.layers.length).toBe(HERO_SCENE_LAYERS_MAX);
    expect(next.scene?.colors).toEqual(HERO_SCENE_DEFAULT_COLORS);
  });

  it('creates a scene from the first layer', () => {
    expect(withHeroSceneLayers(config(), [layer('a.svg')]).scene).toEqual({ layers: [layer('a.svg')] });
  });

  it('writes all four defaults on the first colour change, then applies it', () => {
    const cfg = config({ scene: { layers: [layer('a.svg')] } });
    expect(withHeroSceneColor(cfg, 'accent', '#123456').scene?.colors).toEqual({ ...HERO_SCENE_DEFAULT_COLORS, accent: '#123456' });
  });

  it('changes one stored colour and leaves the others', () => {
    const colors = { background: '#111111', text: '#222222', accent: '#333333', accentText: '#444444' };
    const cfg = config({ scene: { layers: [layer('a.svg')], colors } });
    expect(withHeroSceneColor(cfg, 'text', '#abcdef').scene?.colors).toEqual({ ...colors, text: '#abcdef' });
  });

  it('does nothing without a layer', () => {
    const cfg = config();
    expect(withHeroSceneColor(cfg, 'text', '#abcdef')).toBe(cfg);
  });
});
