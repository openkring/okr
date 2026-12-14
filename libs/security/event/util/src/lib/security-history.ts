import type { SecurityEventHistoryEntry } from '@okr/shared-models';

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === 'object') {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(src).sort()) {
      if (src[key] !== undefined) out[key] = canonicalize(src[key]);
    }
    return out;
  }
  return value;
}

/**
 * The string a history entry is hashed over (sha256 happens in Cloud Functions). Keys are
 * sorted recursively, so the result does not depend on property order; a stray `hash`
 * field is ignored. Includes `prevHash`, which chains the entries.
 */
export function canonicalHistoryEntry(e: Omit<SecurityEventHistoryEntry, 'hash'>): string {
  const { hash: _ignored, ...rest } = e as Omit<SecurityEventHistoryEntry, 'hash'> & { hash?: string };
  return JSON.stringify(canonicalize(rest));
}
