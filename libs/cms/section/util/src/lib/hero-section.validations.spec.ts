import { describe, expect, it } from 'vitest';
import { HERO_OVERLAY_DEFAULT, HERO_SECTION_SHAPE, HeroSection } from '@okr/shared-models';

import { HERO_FACTS_LABEL_LENGTH, heroSectionValidations } from './hero-section.validations';

describe('heroSectionValidations', () => {
  it('does not flag a valid title', () => {
    expect(heroSectionValidations({ ...HERO_SECTION_SHAPE }).hasErrors('title')).toBe(false);
  });

  it('flags a non-string title', () => {
    const model = { ...HERO_SECTION_SHAPE, title: 123 } as unknown as HeroSection;
    expect(heroSectionValidations(model).hasErrors('title')).toBe(true);
  });
});

describe('heroSectionValidations ctas', () => {
  const withCtas = (ctas: unknown) =>
    ({ ...HERO_SECTION_SHAPE, properties: { ...HERO_SECTION_SHAPE.properties, ctas } }) as unknown as HeroSection;
  const cta = (over = {}) => ({ label: 'Los', url: '#a', style: 'primary', ...over });

  it('does not flag a hero without ctas', () => {
    expect(heroSectionValidations({ ...HERO_SECTION_SHAPE }).hasErrors('ctas')).toBe(false);
  });

  it('accepts two valid ctas', () => {
    expect(heroSectionValidations(withCtas([cta(), cta()])).hasErrors('ctas')).toBe(false);
  });

  it('flags more than two ctas', () => {
    expect(heroSectionValidations(withCtas([cta(), cta(), cta()])).hasErrors('ctas')).toBe(true);
  });

  it('flags an empty label or an unsafe url', () => {
    expect(heroSectionValidations(withCtas([cta({ label: '' })])).hasErrors('ctas[0].label')).toBe(true);
    expect(heroSectionValidations(withCtas([cta({ url: 'javascript:x' })])).hasErrors('ctas[0].url')).toBe(true);
  });
});

describe('heroSectionValidations overlay and layout', () => {
  const withProps = (props: Record<string, unknown>) =>
    ({ ...HERO_SECTION_SHAPE, properties: { ...HERO_SECTION_SHAPE.properties, ...props } }) as unknown as HeroSection;
  const overlay = (over = {}) => ({ ...HERO_OVERLAY_DEFAULT, ...over });

  it('does not flag a hero without overlay, height or focus', () => {
    const r = heroSectionValidations({ ...HERO_SECTION_SHAPE });
    expect(r.hasErrors('overlay.darkening')).toBe(false);
    expect(r.hasErrors('height')).toBe(false);
    expect(r.hasErrors('focus')).toBe(false);
  });

  it('accepts darkening 0 and 80', () => {
    expect(heroSectionValidations(withProps({ overlay: overlay({ darkening: 0 }) })).hasErrors('overlay.darkening')).toBe(false);
    expect(heroSectionValidations(withProps({ overlay: overlay({ darkening: 80 }) })).hasErrors('overlay.darkening')).toBe(false);
  });

  it('rejects darkening 81 and a negative one', () => {
    expect(heroSectionValidations(withProps({ overlay: overlay({ darkening: 81 }) })).hasErrors('overlay.darkening')).toBe(true);
    expect(heroSectionValidations(withProps({ overlay: overlay({ darkening: -1 }) })).hasErrors('overlay.darkening')).toBe(true);
  });

  it('rejects an unusable text colour', () => {
    expect(heroSectionValidations(withProps({ overlay: overlay({ color: 'red; x' }) })).hasErrors('overlay.color')).toBe(true);
    expect(heroSectionValidations(withProps({ overlay: overlay({ color: '#fff' }) })).hasErrors('overlay.color')).toBe(false);
    expect(heroSectionValidations(withProps({ gradient: { from: '#009d53', to: '#014da2' } })).hasErrors('gradient.from')).toBe(false);
    expect(heroSectionValidations(withProps({ gradient: { from: 'green', to: '#014da2' } })).hasErrors('gradient.from')).toBe(true);
    expect(heroSectionValidations(withProps({ gradient: { from: '#fff', to: '#12345' } })).hasErrors('gradient.to')).toBe(true);
    expect(heroSectionValidations(withProps({})).hasErrors('gradient.from')).toBe(false);
  });

  it('accepts the named heights and a positive px height', () => {
    for (const height of ['S', 'M', 'L', 'full', 320]) {
      expect(heroSectionValidations(withProps({ height })).hasErrors('height')).toBe(false);
    }
  });

  it('rejects a zero, negative or unknown height', () => {
    for (const height of [0, -10, 'XL']) {
      expect(heroSectionValidations(withProps({ height })).hasErrors('height')).toBe(true);
    }
  });

  it('rejects an unknown focus', () => {
    expect(heroSectionValidations(withProps({ focus: 'left' })).hasErrors('focus')).toBe(true);
    expect(heroSectionValidations(withProps({ focus: 'top' })).hasErrors('focus')).toBe(false);
  });
});

describe('heroSectionValidations image references (1.200)', () => {
  const ref = (url: string) => ({ label: 'a', type: 1, url, altText: 'a' });

  it('accepts a person portrait as cover and an org logo as logo', () => {
    const model = {
      ...HERO_SECTION_SHAPE,
      properties: { ...HERO_SECTION_SHAPE.properties, hero: ref('avatar:person.p1'), logo: ref('avatar:org.o1') },
    } as unknown as HeroSection;
    const r = heroSectionValidations(model);
    expect(r.hasErrors('hero.url')).toBe(false);
    expect(r.hasErrors('logo.url')).toBe(false);
  });
});

describe('heroSectionValidations facts and side image (1.214)', () => {
  const withProps = (props: Record<string, unknown>) =>
    ({ ...HERO_SECTION_SHAPE, properties: { ...HERO_SECTION_SHAPE.properties, ...props } }) as unknown as HeroSection;
  const facts = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `L${i}`, value: `V${i}` }));

  it('accepts 12 facts and flags 13', () => {
    expect(heroSectionValidations(withProps({ facts: facts(12) })).hasErrors('facts')).toBe(false);
    expect(heroSectionValidations(withProps({ facts: facts(13) })).hasErrors('facts')).toBe(true);
  });

  it('requires label and value of each fact', () => {
    const r = heroSectionValidations(withProps({ facts: [{ label: '', value: 'x' }, { label: 'y', value: '' }] }));
    expect(r.hasErrors('facts[0].label')).toBe(true);
    expect(r.hasErrors('facts[1].value')).toBe(true);
  });

  it('does not flag a hero without facts or side image', () => {
    expect(heroSectionValidations({ ...HERO_SECTION_SHAPE }).hasErrors()).toBe(false);
  });

  it('caps the facts heading', () => {
    expect(heroSectionValidations(withProps({ factsLabel: 'x'.repeat(HERO_FACTS_LABEL_LENGTH + 1) })).hasErrors('factsLabel')).toBe(true);
    expect(heroSectionValidations(withProps({ factsLabel: 'Kurzprofil' })).hasErrors('factsLabel')).toBe(false);
  });
});

describe('heroSectionValidations scene', () => {
  const withProps = (props: Record<string, unknown>) =>
    ({ ...HERO_SECTION_SHAPE, properties: { ...HERO_SECTION_SHAPE.properties, ...props } }) as unknown as HeroSection;
  const layer = { ...HERO_SECTION_SHAPE.properties.hero, url: 'a/b.svg' };
  const colors = { background: '#102030', text: '#fff', accent: '#ff0000', accentText: '#000' };

  it('is valid without a scene', () => {
    expect(heroSectionValidations({ ...HERO_SECTION_SHAPE }).hasErrors()).toBe(false);
  });

  it('accepts four layers and flags five', () => {
    expect(heroSectionValidations(withProps({ scene: { layers: Array(4).fill(layer) } })).hasErrors('scene.layers')).toBe(false);
    expect(heroSectionValidations(withProps({ scene: { layers: Array(5).fill(layer) } })).hasErrors('scene.layers')).toBe(true);
  });

  it('flags an invalid colour on its name', () => {
    const r = heroSectionValidations(withProps({ scene: { layers: [layer], colors: { ...colors, accent: '#12' } } }));
    expect(r.hasErrors('scene.colors.accent')).toBe(true);
    expect(r.hasErrors('scene.colors.text')).toBe(false);
    expect(heroSectionValidations(withProps({ scene: { layers: [layer], colors } })).hasErrors('scene.colors.accent')).toBe(false);
  });
});

describe('heroSectionValidations zoom', () => {
  const zoom = (over = {}) => ({ locationKey: 'dieni', label: 'Dieni', latitude: 46.67, longitude: 8.74, ...over });
  const withProps = (props: unknown) =>
    ({ ...HERO_SECTION_SHAPE, properties: { ...HERO_SECTION_SHAPE.properties, ...(props as object) } }) as unknown as HeroSection;

  it('does no zoom checks without a variant', () => {
    const res = heroSectionValidations(withProps({ zoom: zoom({ locationKey: '', pitch: 99 }) }));
    expect(res.hasErrors('zoom.locationKey')).toBe(false);
    expect(res.hasErrors('zoom.pitch')).toBe(false);
  });
  it('does no zoom checks for the image variant', () => {
    expect(heroSectionValidations(withProps({ variant: 'image' })).hasErrors('zoom.locationKey')).toBe(false);
  });
  it('flags the zoom variant without a location', () => {
    expect(heroSectionValidations(withProps({ variant: 'zoom' })).hasErrors('zoom.locationKey')).toBe(true);
    expect(heroSectionValidations(withProps({ variant: 'zoom', zoom: zoom({ locationKey: '' }) })).hasErrors('zoom.locationKey')).toBe(true);
  });
  it('accepts a valid zoom', () => {
    expect(heroSectionValidations(withProps({ variant: 'zoom', zoom: zoom({ zoom: 16, pitch: 60, bearing: -25 }) })).hasErrors()).toBe(false);
  });
  it('flags a pitch, zoom or bearing out of range', () => {
    expect(heroSectionValidations(withProps({ variant: 'zoom', zoom: zoom({ pitch: 99 }) })).hasErrors('zoom.pitch')).toBe(true);
    expect(heroSectionValidations(withProps({ variant: 'zoom', zoom: zoom({ zoom: 20 }) })).hasErrors('zoom.zoom')).toBe(true);
    expect(heroSectionValidations(withProps({ variant: 'zoom', zoom: zoom({ bearing: 270 }) })).hasErrors('zoom.bearing')).toBe(true);
  });
  it('flags an unknown variant', () => {
    expect(heroSectionValidations(withProps({ variant: 'sphere' })).hasErrors('variant')).toBe(true);
  });
});
