import { describe, expect, it } from 'vitest';

import type { FeatureBlock } from './feature-catalogue.types';
import { coreBootstrapBlocks, defaultOnBlockIds } from './core-bootstrap.util';

const block = (id: string, core = false, extra: Partial<FeatureBlock> = {}): FeatureBlock => ({ id, core, menu: [], dependsOn: [], ...extra } as unknown as FeatureBlock);
const catalogue = [block('auth', true), block('cms', true), block('profile', true), block('vcard', true), block('calevent'), block('finance')];
const withUhu = [...catalogue, block('chat'), block('uhu', false, { defaultOn: true, dependsOn: ['chat'] })];

describe('coreBootstrapBlocks', () => {
  it('gives every core block to a tenant that has never stored one (new tenant, first save)', () => {
    expect(coreBootstrapBlocks(catalogue, []).map(b => b.id)).toEqual(['auth', 'cms', 'profile', 'vcard']);
    expect(coreBootstrapBlocks(catalogue, ['calevent', 'finance']).map(b => b.id)).toEqual(['auth', 'cms', 'profile', 'vcard']);
  });

  it('leaves an established tenant alone, even when one core block is not stored (vcard on scs)', () => {
    expect(coreBootstrapBlocks(catalogue, ['auth', 'cms', 'profile', 'calevent'])).toEqual([]);
  });

  it('leaves a legacy tenant without the field alone (it reads as every block enabled)', () => {
    expect(coreBootstrapBlocks(catalogue, undefined)).toEqual([]);
  });
});

describe('coreBootstrapBlocks with defaultOn blocks (spec 1.188)', () => {
  it('adds defaultOn blocks and their dependencies on a first save', () => {
    const ids = coreBootstrapBlocks(withUhu, []).map(b => b.id);
    expect(ids).toEqual(['auth', 'cms', 'profile', 'vcard', 'uhu', 'chat']);
  });

  it('does not duplicate a defaultOn block that is itself core', () => {
    const cat = [block('auth', true, { defaultOn: true }), block('cms', true)];
    expect(coreBootstrapBlocks(cat, []).map(b => b.id)).toEqual(['auth', 'cms']);
  });

  it('leaves an established selection untouched (no uhu added to a tenant that stores core blocks)', () => {
    expect(coreBootstrapBlocks(withUhu, ['auth', 'cms', 'profile', 'calevent'])).toEqual([]);
  });

  it('leaves a legacy tenant without the field alone', () => {
    expect(coreBootstrapBlocks(withUhu, undefined)).toEqual([]);
  });
});

describe('defaultOnBlockIds', () => {
  it('returns defaultOn blocks plus their dependency closure', () => {
    expect(defaultOnBlockIds(withUhu)).toEqual(['uhu', 'chat']);
  });
  it('is empty when no block is defaultOn', () => {
    expect(defaultOnBlockIds(catalogue)).toEqual([]);
  });
});
