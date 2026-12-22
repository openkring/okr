import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DRAWING_I18N_KEYS } from './drawing-i18n';
import { PFX } from './scope';

const flatten = (o: Record<string, unknown>, p = ''): string[] =>
  Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' && v !== null ? flatten(v as Record<string, unknown>, p + k + '.') : [p + k]));

describe('DRAWING_I18N_KEYS', () => {
  const langs = ['de', 'en', 'fr', 'es', 'it'];
  const keys = Object.values(DRAWING_I18N_KEYS);
  it.each(langs)('%s.json holds every key', (lang) => {
    const json = JSON.parse(readFileSync(join(__dirname, '..', 'i18n', `${lang}.json`), 'utf8'));
    const have = flatten(json).map((k) => PFX + k);
    for (const key of keys) expect(have).toContain(key);
    expect(have.length).toBe(keys.length);
  });
});
