// apps/functions/src/pdf/handlebars-helpers.spec.ts
import Handlebars from 'handlebars';
import { describe, expect, it } from 'vitest';
import { checkTemplateFields, RESERVED_FIELD_KEYS } from '@okr/content-pdf-template-util';
import { FIELD_KEY_PATTERN } from '@okr/forms-util';
import type { Field } from '@okr/shared-models';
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

  // Handlebars does not escape what a block helper returns, so the template check must report these forms.
  it.each(['formatIban', 'formatReference', 'formatDate'])('%s prints its value raw as a block, and the check reports it', async (helper) => {
    await registerHelpers();
    const html = `{{#${helper} kunde}}{{/${helper}}}`;
    expect(Handlebars.compile(html)({ kunde: '<b>' })).toBe('<b>');
    const fields = [{ id: 'k', key: 'kunde', type: 'text', label: 'Kunde', required: false, width: 'full', order: 0 }] as Field[];
    expect(checkTemplateFields({ html, fields }, Handlebars.parse)).toContainEqual({ kind: 'raw', name: 'kunde', line: 1 });
  });
});
