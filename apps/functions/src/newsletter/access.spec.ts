import { describe, expect, it } from 'vitest';
import { NEWSLETTER_BLOCK, newsletterBlockEnabled } from './access';

function dbWith(doc: { exists: boolean; features?: string[] }) {
  return {
    collection: (name: string) => ({
      doc: (id: string) => ({
        get: async () => ({
          exists: doc.exists,
          get: (field: string) => (name === 'app-config' && id === 't1' && field === 'enabledFeatures' ? doc.features : undefined),
        }),
      }),
    }),
  } as never;
}

describe('newsletterBlockEnabled', () => {
  it('names the block', () => expect(NEWSLETTER_BLOCK).toBe('newsletter'));
  it('is true when enabledFeatures lists the block', async () => {
    expect(await newsletterBlockEnabled(dbWith({ exists: true, features: ['group', 'newsletter'] }), 't1')).toBe(true);
  });
  it('is false when the block is not listed', async () => {
    expect(await newsletterBlockEnabled(dbWith({ exists: true, features: ['group'] }), 't1')).toBe(false);
  });
  it('is false when enabledFeatures is absent', async () => {
    expect(await newsletterBlockEnabled(dbWith({ exists: true }), 't1')).toBe(false);
  });
  it('is false for a missing app-config doc', async () => {
    expect(await newsletterBlockEnabled(dbWith({ exists: false }), 't1')).toBe(false);
  });
});
