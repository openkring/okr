import { describe, expect, it } from 'vitest';

import { ButtonAction, ImageMapArea, ImageMapSection, IMAGEMAP_CONFIG_SHAPE } from '@okr/shared-models';

import { imageMapAreaField, imageMapAreaIndex, imageMapColumnField, imageMapSectionValidations } from './imagemap-section.validations';

const area = (more: Partial<ImageMapArea> = {}): ImageMapArea =>
  ({ id: 'a', label: 'A', shape: 'point', coords: [10, 10], icon: '', action: { type: ButtonAction.None, url: '', altText: '' }, caption: '', values: {}, ...more });
const model = (props: Partial<ImageMapSection['properties']>): ImageMapSection =>
  ({ type: 'imagemap', title: '', name: 'x', tenants: ['t'], properties: { ...IMAGEMAP_CONFIG_SHAPE, image: { ...IMAGEMAP_CONFIG_SHAPE.image, url: 'tenant/t/a.jpg' }, ...props } }) as unknown as ImageMapSection;
const own = (r: ReturnType<typeof imageMapSectionValidations>) => Object.keys(r.getErrors()).filter((f) => f.startsWith('imagemap.'));

describe('imageMapSectionValidations', () => {
  it('accepts a complete map', () => {
    const r = imageMapSectionValidations(model({ areas: [area(), area({ id: 'b', label: 'B', shape: 'rect', coords: [1, 1, 5, 5] })] }));
    expect(own(r)).toEqual([]);
  });

  it('requires the base image', () => {
    const r = imageMapSectionValidations(model({ image: { ...IMAGEMAP_CONFIG_SHAPE.image, url: '' } }));
    expect(r.hasErrors('imagemap.image')).toBe(true);
  });

  it('requires unique labels', () => {
    const r = imageMapSectionValidations(model({ areas: [area(), area({ id: 'b', label: ' a ' }), area({ id: 'c', label: '' })] }));
    expect(r.hasErrors(imageMapAreaField(0, 'label'))).toBe(false);
    expect(r.hasErrors(imageMapAreaField(1, 'label'))).toBe(true);
    expect(r.hasErrors(imageMapAreaField(2, 'label'))).toBe(true);
  });

  it('rejects coordinates outside the image', () => {
    const r = imageMapSectionValidations(model({ areas: [area({ shape: 'polygon', coords: [0, 0, 120, 0, 50, 50] })] }));
    expect(r.hasErrors(imageMapAreaField(0, 'coords'))).toBe(true);
  });

  it('checks the target of an action', () => {
    const r = imageMapSectionValidations(model({ areas: [
      area({ action: { type: ButtonAction.Navigate, url: 'kontakt', altText: '' } }),
      area({ id: 'b', label: 'B', action: { type: ButtonAction.Browse, url: '/x', altText: '' } }),
      area({ id: 'c', label: 'C', action: { type: ButtonAction.Download, url: '', altText: '' } }),
      area({ id: 'd', label: 'D', action: { type: ButtonAction.Navigate, url: '/public/@TID@-x', altText: '' } }),
    ] }));
    expect(r.hasErrors(imageMapAreaField(0, 'url'))).toBe(true);
    expect(r.hasErrors(imageMapAreaField(1, 'url'))).toBe(true);
    expect(r.hasErrors(imageMapAreaField(2, 'url'))).toBe(true);
    expect(r.hasErrors(imageMapAreaField(3, 'url'))).toBe(false);
  });

  it('requires a reaction image for the image panel', () => {
    const r = imageMapSectionValidations(model({ panel: 'image', areas: [area()] }));
    expect(r.hasErrors(imageMapAreaField(0, 'image'))).toBe(true);
  });

  it('requires unique column keys and labels', () => {
    const r = imageMapSectionValidations(model({ columns: [
      { key: 'k', label: 'K', type: 'text', advanced: false }, { key: 'k', label: '', type: 'number', advanced: false },
    ] }));
    expect(r.hasErrors(imageMapColumnField(1, 'key'))).toBe(true);
    expect(r.hasErrors(imageMapColumnField(1, 'label'))).toBe(true);
    expect(r.hasErrors(imageMapColumnField(0, 'key'))).toBe(false);
  });

  it('maps an error to its area', () => {
    expect(imageMapAreaIndex('imagemap.a3.label')).toBe(3);
    expect(imageMapAreaIndex('imagemap.c3.label')).toBeUndefined();
  });
});
