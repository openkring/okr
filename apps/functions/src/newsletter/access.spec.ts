import { describe, expect, it } from 'vitest';
import { NEWSLETTER_BLOCK, newsletterBlockEnabled } from './access';

interface Fixture {
  config?: { features?: string[] };
  rollouts?: Record<string, unknown>[];
}

function dbWith(f: Fixture) {
  return {
    collection: (name: string) => {
      if (name === 'app-config') {
        return {
          doc: (id: string) => ({
            get: async () => ({
              exists: !!f.config && id === 't1',
              get: (field: string) => (field === 'enabledFeatures' ? f.config?.features : undefined),
            }),
          }),
        };
      }
      return { get: async () => ({ docs: (f.rollouts ?? []).map(r => ({ id: r['okey'] as string, data: () => r })) }) };
    },
  } as never;
}

/** `newsletter` is a beta block: a tenant gets it only through the rollout allow-list. */
const allow = { okey: 'newsletter', availability: 'beta', allowTenants: ['t1'], denyTenants: [] };

describe('newsletterBlockEnabled', () => {
  it('names the block', () => expect(NEWSLETTER_BLOCK).toBe('newsletter'));
  it('is true when enabled and the rollout offers it', async () => {
    expect(await newsletterBlockEnabled(dbWith({ config: { features: ['subject', 'newsletter'] }, rollouts: [allow] }), 't1')).toBe(true);
  });
  it('is false when the block is not enabled', async () => {
    expect(await newsletterBlockEnabled(dbWith({ config: { features: ['subject'] }, rollouts: [allow] }), 't1')).toBe(false);
  });
  it('is false when a rollout withdraws an enabled block', async () => {
    const withdrawn = { ...allow, availability: 'disabled' };
    expect(await newsletterBlockEnabled(dbWith({ config: { features: ['newsletter'] }, rollouts: [withdrawn] }), 't1')).toBe(false);
  });
  it('is false when the tenant is on the deny-list', async () => {
    const denied = { ...allow, denyTenants: ['t1'] };
    expect(await newsletterBlockEnabled(dbWith({ config: { features: ['newsletter'] }, rollouts: [denied] }), 't1')).toBe(false);
  });
  it('is false for a missing app-config doc', async () => {
    expect(await newsletterBlockEnabled(dbWith({ rollouts: [allow] }), 't1')).toBe(false);
  });
});
