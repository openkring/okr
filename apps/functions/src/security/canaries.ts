// The decoy documents and objects of W9 (spec 1.228 §4.9, Plan E). Their ids live in the secret SECURITY_CANARIES
// (`{ "docs": string[], "objects": string[] }`, written by the operator from scripts/seed-security-canaries.mjs), because
// the core repo is public. The secret must exist before a deploy: a declared but missing one fails it.
//
// Reading is tolerant: a missing, empty or malformed secret means no canaries. Its content never reaches the log.
import { defineSecret } from 'firebase-functions/params';
import { logger } from 'firebase-functions/v2';

export const securityCanaries = defineSecret('SECURITY_CANARIES');

export interface Canaries {
  /** document ids */
  docs: ReadonlySet<string>;
  /** names of Storage objects */
  objects: ReadonlySet<string>;
}

const NONE: Canaries = { docs: new Set(), objects: new Set() };

let cached: Canaries | undefined;

/** Forgets the parsed secret (tests). */
export function resetCanaries(): void {
  cached = undefined;
}

const idsOf = (v: unknown): ReadonlySet<string> | undefined => {
  if (v === undefined) return new Set();
  return Array.isArray(v) && v.every((x) => typeof x === 'string' && x !== '') ? new Set(v as string[]) : undefined;
};

function parse(): Canaries | 'missing' | 'malformed' {
  try {
    const raw = securityCanaries.value();
    if (!raw?.trim()) return 'missing';
    const json: unknown = JSON.parse(raw);
    if (json === null || typeof json !== 'object' || Array.isArray(json)) return 'malformed';
    const { docs, objects } = json as Record<string, unknown>;
    const [d, o] = [idsOf(docs), idsOf(objects)];
    return d && o && (docs !== undefined || objects !== undefined) ? { docs: d, objects: o } : 'malformed';
  } catch { // never the error itself: a JSON error quotes the secret
    return 'malformed';
  }
}

/** The canaries, parsed once per instance; none (and one warning) when the secret is missing or malformed. Never throws. */
export function canariesOf(): Canaries {
  if (!cached) {
    const parsed = parse();
    if (typeof parsed === 'string') logger.warn(`security canaries: none (${parsed})`);
    cached = typeof parsed === 'string' ? NONE : parsed;
  }
  return cached;
}
