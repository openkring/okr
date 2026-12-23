import type { FeatureBlock, FeatureBlockSummary, MenuKeyNode } from './feature-catalogue.types';

/** One block of the generated `FEATURE_INDEX`: its menu keys flattened, in catalogue order. */
export interface FeatureIndexEntry extends FeatureBlockSummary {
  menu: readonly { key: string }[];
}

/**
 * The runtime half of the catalogue: what routes, menu, dashboard and FeatureStore read at
 * startup. `scripts/gen-feature-index.mjs` writes it to `feature-index.generated.ts`, and
 * `feature-index.spec.ts` fails when that file no longer matches `FEATURE_BLOCKS`.
 */
export function deriveFeatureIndex(blocks: readonly FeatureBlock[]): FeatureIndexEntry[] {
  return blocks.map(block => {
    const keys: string[] = [];
    const visit = (specs: readonly MenuKeyNode[]): void => specs.forEach(s => {
      if (!keys.includes(s.key)) keys.push(s.key);
      visit(s.children ?? []);
    });
    visit(block.menu);
    return {
      id: block.id,
      ...(block.core === true ? { core: true } : {}),
      defaultAvailability: block.defaultAvailability,
      dependsOn: [...block.dependsOn],
      menu: keys.map(key => ({ key })),
    };
  });
}

/** The generated file's source, one block per line. Shared by the generator and the spec. */
export function renderFeatureIndex(index: readonly FeatureIndexEntry[]): string {
  const q = (s: string): string => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  const line = (e: FeatureIndexEntry): string =>
    `  { id: ${q(e.id)}, ${e.core ? 'core: true, ' : ''}defaultAvailability: ${q(e.defaultAvailability)}, ` +
    `dependsOn: [${e.dependsOn.map(q).join(', ')}], menu: [${e.menu.map(m => `{ key: ${q(m.key)} }`).join(', ')}] },`;
  return [
    '// GENERATED from FEATURE_BLOCKS by scripts/gen-feature-index.mjs — do not edit by hand.',
    '// After changing feature-blocks.ts run `pnpm feature-index:write`; feature-index.spec.ts fails until then.',
    '// The app reads this at startup instead of the full catalogue (labels, seed data, menu row definitions).',
    "import type { FeatureIndexEntry } from './feature-index.util';",
    '',
    'export const FEATURE_INDEX: readonly FeatureIndexEntry[] = [',
    ...index.map(line),
    '];',
    '',
  ].join('\n');
}
