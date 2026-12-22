import { describe, expect, it } from 'vitest';

import { drawingValidations } from './drawing.validations';

const valid = { name: 'Plan', width: 1600, height: 900, roleNeeded: 'registered', editRoleNeeded: 'contentAdmin' };

describe('drawingValidations', () => {
  it('accepts a valid drawing', () => {
    expect(drawingValidations(valid).isValid()).toBe(true);
  });
  it('requires a name', () => {
    const res = drawingValidations({ ...valid, name: '' });
    expect(res.hasErrors('name')).toBe(true);
  });
  it.each([99, 10001])('rejects width %s', (w) => {
    expect(drawingValidations({ ...valid, width: w }).hasErrors('width')).toBe(true);
  });
  it.each([99, 10001])('rejects height %s', (h) => {
    expect(drawingValidations({ ...valid, height: h }).hasErrors('height')).toBe(true);
  });
  it('accepts the bounds', () => {
    expect(drawingValidations({ ...valid, width: 100, height: 10000 }).isValid()).toBe(true);
  });
  it('rejects unknown roles', () => {
    expect(drawingValidations({ ...valid, roleNeeded: 'boss' }).hasErrors('roleNeeded')).toBe(true);
    expect(drawingValidations({ ...valid, editRoleNeeded: 'x' }).hasErrors('editRoleNeeded')).toBe(true);
  });
});
