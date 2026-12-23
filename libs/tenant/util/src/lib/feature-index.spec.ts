import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FEATURE_BLOCKS } from './feature-blocks';
import { FEATURE_INDEX } from './feature-index.generated';
import { deriveFeatureIndex, renderFeatureIndex } from './feature-index.util';
import { blockOwnersOfMenuKey } from './feature-routes.util';
import { effectiveFeatures } from './feature-rollout.util';

describe('FEATURE_INDEX', () => {
  it('is up to date with FEATURE_BLOCKS (else run `pnpm feature-index:write`)', () => {
    const file = readFileSync(join(__dirname, 'feature-index.generated.ts'), 'utf8');
    expect(file).toBe(renderFeatureIndex(deriveFeatureIndex(FEATURE_BLOCKS)));
    expect(FEATURE_INDEX).toEqual(deriveFeatureIndex(FEATURE_BLOCKS));
  });

  it('gives the same effective features as the full catalogue', () => {
    for (const enabled of [undefined, [], ['calevent'], FEATURE_BLOCKS.map(b => b.id)]) {
      const input = { rollouts: [], enabled, tenantId: 'scs' };
      expect(effectiveFeatures({ ...input, catalogue: FEATURE_INDEX }))
        .toEqual(effectiveFeatures({ ...input, catalogue: FEATURE_BLOCKS }));
    }
  });

  it('gives the same owners for every menu key, nested ones included', () => {
    const keys = new Set<string>();
    const visit = (specs: { key: string; children?: unknown[] }[]): void =>
      specs.forEach(s => { keys.add(s.key); visit((s.children ?? []) as { key: string }[]); });
    FEATURE_BLOCKS.forEach(b => visit(b.menu));
    expect(keys.size).toBeGreaterThan(50);
    for (const key of [...keys, 'tenant-authored-x']) {
      expect(blockOwnersOfMenuKey(FEATURE_INDEX, key)).toEqual(blockOwnersOfMenuKey(FEATURE_BLOCKS, key));
    }
  });
});
