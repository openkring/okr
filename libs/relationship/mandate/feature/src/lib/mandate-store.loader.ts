import type { MandateStore } from './mandate.store';

/**
 * Loader for `MandateStore` (lazy-loading skill, rule 3): `import('@okr/relationship-mandate-feature')` binds the whole
 * barrel wherever eager code imports it statically; this relative import stays a chunk of its own.
 */
export async function loadMandateStore(): Promise<typeof MandateStore> {
  return (await import('./mandate.store')).MandateStore;
}
