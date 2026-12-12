import { describe, expect, it } from 'vitest';

import { BEFORE_AFTER_SECTION_SHAPE, BeforeAfterConfig, BeforeAfterSection, IMAGE_CONFIG_SHAPE } from '@okr/shared-models';

import { BEFORE_AFTER_LABEL_LENGTH, beforeAfterSectionValidations } from './before-after-section.validations';

const img = (url: string) => ({ ...IMAGE_CONFIG_SHAPE, url });
const section = (config: Partial<BeforeAfterConfig>): BeforeAfterSection => ({
  ...BEFORE_AFTER_SECTION_SHAPE,
  okey: 'k', name: 'n', title: 't', tenants: ['t1'],
  properties: { ...BEFORE_AFTER_SECTION_SHAPE.properties, before: img('a.png'), after: img('b.png'), ...config },
} as BeforeAfterSection);

const hasErrors = (config: Partial<BeforeAfterConfig>, field: string): boolean =>
  beforeAfterSectionValidations(section(config)).hasErrors(field);

describe('beforeAfterSectionValidations', () => {
  it('accepts a section with both pictures', () => {
    expect(beforeAfterSectionValidations(section({})).hasErrors()).toBe(false);
  });

  it('requires both pictures', () => {
    expect(hasErrors({ before: img('') }, 'beforeAfter.before')).toBe(true);
    expect(hasErrors({ after: img(' ') }, 'beforeAfter.after')).toBe(true);
  });

  it('rejects an unknown orientation', () => {
    expect(hasErrors({ orientation: 'vertical' }, 'beforeAfter.orientation')).toBe(false);
    expect(hasErrors({ orientation: 'diagonal' as BeforeAfterConfig['orientation'] }, 'beforeAfter.orientation')).toBe(true);
  });

  it('keeps the start position within 0..100', () => {
    expect(hasErrors({ start: 0 }, 'beforeAfter.start')).toBe(false);
    expect(hasErrors({ start: 100 }, 'beforeAfter.start')).toBe(false);
    expect(hasErrors({ start: -1 }, 'beforeAfter.start')).toBe(true);
    expect(hasErrors({ start: 101 }, 'beforeAfter.start')).toBe(true);
  });

  it('caps the label length', () => {
    expect(hasErrors({ beforeLabel: 'x'.repeat(BEFORE_AFTER_LABEL_LENGTH) }, 'beforeAfter.beforeLabel')).toBe(false);
    expect(hasErrors({ afterLabel: 'x'.repeat(BEFORE_AFTER_LABEL_LENGTH + 1) }, 'beforeAfter.afterLabel')).toBe(true);
  });
});
