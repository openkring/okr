// apps/functions/src/pdf/handlebars-helpers.spec.ts
import Handlebars from 'handlebars';
import { describe, expect, it } from 'vitest';
import { RESERVED_FIELD_KEYS } from '@okr/content-pdf-template-util';
import { FIELD_KEY_PATTERN } from '@okr/forms-util';
import { registerHelpers } from './handlebars-helpers';

describe('registerHelpers', () => {
  // A helper wins over a field of the same name, so the field would never print (spec 1.246).
  // A new helper belongs in HELPER_NAMES of template-fields.util.ts.
  it('registers no helper whose name is free as a field key', async () => {
    await registerHelpers();
    const names = Object.keys(Handlebars.helpers).filter((name) => FIELD_KEY_PATTERN.test(name));
    expect(names).toContain('formatMoney');
    expect(names.filter((name) => !RESERVED_FIELD_KEYS.includes(name))).toEqual([]);
  });
});
