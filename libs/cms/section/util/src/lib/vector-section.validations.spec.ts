import { describe, expect, it } from 'vitest';

import { VECTOR_SECTION_SHAPE, VectorConfig, VectorSection } from '@okr/shared-models';

import { getSectionValidationSuite } from './section-validation-registry';
import { vectorSectionValidations } from './vector-section.validations';

const section = (config: Partial<VectorConfig>): VectorSection => ({
  ...VECTOR_SECTION_SHAPE,
  okey: 'k', name: 'n', title: 't', tenants: ['t1'],
  properties: { ...VECTOR_SECTION_SHAPE.properties, drawingKey: 'd1', ...config },
} as VectorSection);

const hasErrors = (config: Partial<VectorConfig>, field: string): boolean =>
  vectorSectionValidations(section(config)).hasErrors(field);

describe('vectorSectionValidations', () => {
  it('accepts a section with a drawing', () => {
    expect(vectorSectionValidations(section({})).hasErrors()).toBe(false);
  });

  it('requires a drawing', () => {
    expect(hasErrors({ drawingKey: '' }, 'vector.drawingKey')).toBe(true);
  });

  it('rejects an unknown fit', () => {
    expect(hasErrors({ fit: 'contain' }, 'vector.fit')).toBe(false);
    expect(hasErrors({ fit: 'cover' as VectorConfig['fit'] }, 'vector.fit')).toBe(true);
  });

  it('is the registered suite of the vector type', () => {
    expect(getSectionValidationSuite('vector')).toBe(vectorSectionValidations);
  });
});
