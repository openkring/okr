import { enforce, staticSuite, test } from 'vest';

import { VectorSection } from '@okr/shared-models';

import { baseSectionValidations } from './base-section.validations';

/** The two ways a drawing fills its section (`VectorConfig.fit`). */
export const VECTOR_FITS: readonly VectorSection['properties']['fit'][] = ['width', 'contain'];

// The drawing is chosen in the picker (a selector: its key is never typed and carries no length cap).
// Prefixed with 'vector.': a plain 'fit' could collide with a field of another suite.
export const vectorSectionValidations = staticSuite((model: VectorSection) => {
  baseSectionValidations(model);

  test('vector.drawingKey', 'required', () => {
    enforce(model.properties?.drawingKey ?? '').isNotBlank();
  });

  test('vector.fit', 'invalidEnum', () => {
    enforce((VECTOR_FITS as readonly string[]).includes(model.properties?.fit)).isTruthy();
  });
});
