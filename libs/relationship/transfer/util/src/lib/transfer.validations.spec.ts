import { describe, expect, it } from 'vitest';

import { PersonModel } from '@okr/shared-models';

import { isTransfer, newTransfer } from './transfer.util';
import { transferValidations } from './transfer.validations';

describe('a new transfer of a tenant without resources', () => {
  const person = Object.assign(new PersonModel('bka'), { okey: 'p1', firstName: 'Anna', lastName: 'Muster' });

  it('can be saved: the suite finds no error and the store accepts the model', () => {
    const transfer = newTransfer('bka', person);
    transfer.resource = { ...transfer.resource, name2: 'Buch' };
    expect(transferValidations(transfer, 'bka', '').getErrors()).toEqual({});
    expect(isTransfer(transfer, 'bka')).toBe(true);
  });
});
