import { describe, expect, it } from 'vitest';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { ICON_CONFIG_SHAPE, IconConfig } from '@okr/shared-models';
import { DEFAULT_BUTTON_ICON_SIZE } from '@okr/cms-section-util';

import { IconConfiguration } from './icon-configuration';

function setup(icon: Partial<IconConfig>) {
  // signal inputs cannot be bound through a fixture here (see images-configuration.spec.ts)
  const instance = TestBed.runInInjectionContext(() => new IconConfiguration());
  const cmp = instance as unknown as { size(): number | null; onFieldChange(field: string, value: number | null): void };
  const formData = signal(icon as IconConfig);
  Object.assign(cmp, { formData });
  return { cmp, formData };
}

describe('IconConfiguration icon size', () => {
  it('shows the default of 40 when the icon carries no size', () => {
    expect(DEFAULT_BUTTON_ICON_SIZE).toBe(40);
    expect(ICON_CONFIG_SHAPE.size).toBe(DEFAULT_BUTTON_ICON_SIZE);
    expect(setup({ name: 'download' }).cmp.size()).toBe(40);
  });

  it('stays empty when the field is cleared, then takes the new value', () => {
    const { cmp, formData } = setup({ name: 'download', size: 24 });
    cmp.onFieldChange('size', null);
    expect(cmp.size()).toBeNull();
    cmp.onFieldChange('size', 32);
    expect(cmp.size()).toBe(32);
    expect(formData().size).toBe(32);
  });
});
