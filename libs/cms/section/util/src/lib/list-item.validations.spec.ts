import { describe, expect, it } from 'vitest';

import { listItemValidations } from './list-item.validations';
import { LIST_ITEM_NAME_LENGTH } from './list-section.util';

describe('listItemValidations', () => {
  it('flags an empty name', () => expect(listItemValidations({ name: '' }).hasErrors('name')).toBe(true));
  it('flags a blank name', () => expect(listItemValidations({ name: '   ' }).hasErrors('name')).toBe(true));
  it('accepts a name of the maximum length', () => {
    expect(listItemValidations({ name: 'a'.repeat(LIST_ITEM_NAME_LENGTH) }).hasErrors('name')).toBe(false);
  });
  it('flags a name over the maximum length', () => {
    expect(listItemValidations({ name: 'a'.repeat(LIST_ITEM_NAME_LENGTH + 1) }).hasErrors('name')).toBe(true);
  });
  it('accepts a normal name', () => expect(listItemValidations({ name: 'Milch' }).hasErrors('name')).toBe(false));
});
