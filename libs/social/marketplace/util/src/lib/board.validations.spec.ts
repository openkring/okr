import { describe, expect, it } from 'vitest';

import { MarketplaceBoardModel } from '@okr/shared-models';

import { boardValidations } from './board.validations';

const board = (o: Partial<MarketplaceBoardModel>): MarketplaceBoardModel => Object.assign(new MarketplaceBoardModel('scs'), { name: 'Bootsbörse' }, o);

describe('boardValidations', () => {
  it('needs offers, requests or both (phase B)', () => {
    expect(boardValidations(board({ directions: [] })).getErrors('directions')).not.toEqual([]);
  });
  it('accepts offers only, the default', () => {
    expect(boardValidations(board({})).isValid()).toBe(true);
  });
  it('accepts both directions', () => {
    expect(boardValidations(board({ directions: ['offer', 'request'] })).isValid()).toBe(true);
  });
});
