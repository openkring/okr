// apps/functions/src/pdf/handlebars-helpers.spec.ts
import Handlebars from 'handlebars';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  checkTemplateFields, isBlocking, placeholderOptions, previewPayload, RESERVED_FIELD_KEYS, TEMPLATE_FIELD_TYPES,
} from '@okr/content-pdf-template-util';
import { FIELD_KEY_PATTERN } from '@okr/forms-util';
import type { Field } from '@okr/shared-models';
import { registerHelpers } from './handlebars-helpers';

beforeAll(() => registerHelpers());

describe('registerHelpers', () => {
  // A helper wins over a field of the same name, so the field would never print (spec 1.246).
  // A new helper belongs in HELPERS of template-walker.util.ts.
  it('registers no helper whose name is free as a field key', () => {
    const names = Object.keys(Handlebars.helpers).filter((name) => FIELD_KEY_PATTERN.test(name));
    expect(names).toContain('formatMoney');
    expect(names.filter((name) => !RESERVED_FIELD_KEYS.includes(name))).toEqual([]);
  });
});

describe('formatAmount', () => {
  // without escaping, else the apostrophe is written as &#x27;
  const render = (html: string, data: unknown) => Handlebars.compile(html, { noEscape: true })(data);

  it.each([
    [12000, "12'000.00"], ['1234.5', "1'234.50"], [-950, '-950.00'], [1234567.891, "1'234'567.89"], [-1234567, "-1'234'567.00"],
    [0, '0.00'], [999.999, "1'000.00"], [-0.001, '0.00'],
    ['', ''], [undefined, ''], [null, ''], ['abc', 'abc'], [Infinity, 'Infinity'],
    [1e20, "100'000'000'000'000'000'000.00"], [1e21, '1e+21'], [-1e21, '-1e+21'], ['1000000000000000000000', '1000000000000000000000'],
  ])('prints %s as %s', (v, expected) => {
    expect(render('{{formatAmount v}}', { v })).toBe(expected);
  });
});

describe('formatLines', () => {
  const render = (v: unknown) => Handlebars.compile('{{formatLines v}}')({ v });

  it.each([
    ['a\nb', 'a<br>b'], ['a\r\n\r\nb', 'a<br><br>b'], ['a\rb', 'a<br>b'], ['a', 'a'], [12, '12'], ['', ''], [undefined, ''], [null, ''],
    ['<b>x</b>\n&<script>', '&lt;b&gt;x&lt;/b&gt;<br>&amp;&lt;script&gt;'],
  ])('prints %j as %s', (v, expected) => {
    expect(render(v)).toBe(expected);
  });
});

// The check allows a small part of Handlebars. These specs hold it against the real thing.
describe('checkTemplateFields against Handlebars', () => {
  const field = (key: string, type: Field['type']) => ({ id: key, key, type, label: key, required: false, width: 'full', order: 0 }) as Field;
  const fields = [field('honorar', 'number'), field('mitSpesen', 'checkbox'), field('kunde', 'person')];
  const partials = { kopf: '<{{kunde}}>', name: '<{{name}}>' };
  const data = {
    honorar: 1200, mitSpesen: true, kunde: 'K&M', recipient: { name: 'Rita', isOrg: false }, contract: { startDate: '01.02.2027' },
    signatures: [{ name: 'A', side: 'ours' }, { name: 'B', side: 'theirs' }],
  };
  let env: typeof Handlebars;

  beforeAll(() => {
    env = Handlebars.create();
    env.registerHelper(Handlebars.helpers);
    env.registerHelper('assetUrl', (key: string) => `https://x/${key}?a&b`);
    env.registerPartial(partials);
  });

  const check = (html: string) => {
    // a partial nobody calls would be checked at the top level
    const called = Object.fromEntries(Object.entries(partials).filter(([name]) => html.includes(`{{> ${name}`)));
    return checkTemplateFields({ html, partials: called, fields }, Handlebars.parse).filter((f) => f.kind !== 'unused' && f.kind !== 'noSignatures');
  };
  const render = (html: string) => env.compile(html)(data);

  it.each([
    ['a {{! x }}{{!-- y --}}\\{{honorar}}', 'a {{honorar}}'],
    ['{{honorar}} {{kunde}} {{recipient.name}}', '1200 K&amp;M Rita'],
    ['{{this.honorar}} {{./honorar}} {{@root.honorar}} {{signatures.length}} {{signatures.[1].name}}', '1200 1200 1200 2 B'],
    ['{{#each signatures}}{{@index}}{{@key}}{{@first}}{{@last}}{{name}}{{../honorar}} {{/each}}', '00truefalseA1200 11falsetrueB1200 '],
    ['{{#each signatures as |s i|}}{{i}}{{s.name}}{{/each}}', '0A1B'],
    ['{{#each recipient}}{{@key}}={{this}} {{/each}}', 'name=Rita isOrg=false '],
    ['{{#each signatures}}{{#if name}}{{../honorar}}{{/if}}{{/each}}', '12001200'],
    ['{{#each signatures}}{{#with ../recipient}}{{name}}{{../name}}{{../../honorar}} {{/with}}{{/each}}', 'RitaA1200 RitaB1200 '],
    ['{{#with recipient}}{{name}}{{../honorar}}{{else}}x{{/with}}', 'Rita1200'],
    ['{{#with recipient as |r|}}{{r.name}}{{/with}}{{#with this}}{{honorar}}{{/with}}', 'Rita1200'],
    ['{{#if recipient.isOrg}}a{{else if mitSpesen}}b{{else}}c{{/if}}', 'b'],
    ['{{#unless mitSpesen}}a{{else}}b{{/unless}}{{^if mitSpesen}}c{{/if}}', 'b'],
    ['{{#ifEquals honorar 1200}}a{{else}}b{{/ifEquals}}{{#ifEquals kunde "x"}}a{{else ifEquals honorar 1200}}c{{/ifEquals}}', 'ac'],
    ['{{#if honorar includeZero=true}}a{{/if}}', 'a'],
    ['{{formatIban "CH9300762011623852957"}} {{formatReference "1234567"}}', 'CH93 0076 2011 6238 5295 7 12345 67'],
    ['{{multiply honorar 2}} {{add honorar 1}} {{subtract honorar 1}} {{multiply (add honorar 1) 2}}', '2400.00 1201 1199 2402.00'],
    ['{{{assetUrl "logo"}}}', 'https://x/logo?a&b'],
    ['{{> kopf}}{{> kopf}}', '<K&amp;M><K&amp;M>'],
    ['{{> name recipient}}{{#each signatures}}{{> name}}{{/each}}', '<Rita><A><B>'],
  ])('allows %s, and it renders', (html, expected) => {
    expect(check(html)).toEqual([]);
    expect(render(html).replace(/\u00a0/g, ' ')).toBe(expected);
  });

  it('allows formatLines, and it renders', () => {
    expect(check('{{formatLines kunde}}')).toEqual([]);
    expect(render('{{formatLines kunde}}')).toBe('K&amp;M');
  });

  it('allows formatAmount, and it renders', () => {
    expect(check('{{formatAmount honorar}}')).toEqual([]);
    expect(render('{{formatAmount honorar}}')).toBe('1&#x27;200.00');
  });

  it.each([
    '{{#if}}x{{/if}}', '{{#if 1 2}}x{{/if}}', '{{#unless}}x{{/unless}}', '{{#unless 1 2}}x{{/unless}}',
    '{{#with}}x{{/with}}', '{{#with 1 2}}x{{/with}}', '{{#each}}x{{/each}}', '{{#each signatures 1}}x{{/each}}',
    '{{#ifEquals 1}}x{{/ifEquals}}', '{{#ifEquals 1 1 1}}x{{/ifEquals}}',
    '{{if honorar}}', '{{unless honorar}}', '{{each signatures}}', '{{with recipient}}', '{{ifEquals honorar 1}}',
    '{{#if honorar as |x|}}{{x}}{{/if}}', '{{formatMoney honorar}}', '{{formatDate contract.startDate}}',
    '{{helperMissing honorar}}', '{{blockHelperMissing honorar}}',
    '{{honorar kunde}}', '{{formatBetrag honorar}}', '{{* foo}}', '{{#*foo}}x{{/foo}}', '{{> kopf honorar kunde}}', '{{> @partial-block}}', '{{> fehlt}}',
  ])('blocks %s, which throws', (html) => {
    expect(() => render(html)).toThrow();
    expect(check(html)).toMatchObject([{ kind: 'compile' }]);
  });

  // The values are ready to print, which these two do not expect.
  it.each([
    ['{{formatDate contract.startDate "de-CH"}}', '02.01.2027', 'already formatted'],
    ['{{formatMoney honorar "CHF"}}', 'CHF 12.00', 'formatAmount'],
  ])('blocks %s, which prints the wrong value %s', (html, printed, hint) => {
    expect(render(html).replace(/\u00a0/g, ' ')).toBe(printed);
    expect(check(html)).toEqual([{ kind: 'compile', message: expect.stringContaining(hint), line: 1 }]);
  });

  // The wrong number of arguments does not throw here, but prints nonsense or ignores a value.
  it.each([
    ['{{formatMoney}}', 'CHF NaN'], ['{{formatDate}}', '[object Object]'], ['{{formatIban}}', '[obj ectO bjec t]'],
    ['{{formatReference}}', '[obje ctObj ect]'], ['{{multiply honorar}}', 'NaN'], ['{{add honorar}}', 'NaN'], ['{{subtract honorar}}', 'NaN'],
    ['{{add honorar 1 5}}', '1201'], ['{{recipient}}', '[object Object]'], ['{{signatures}}', '[object Object],[object Object]'],
    ['{{formatIban recipient}}', '[obj ectO bjec t]'], ['{{#formatIban kunde}}{{/formatIban}}', 'K&M'],
  ])('blocks %s, which prints %s', (html, printed) => {
    expect(render(html).replace(/\u00a0/g, ' ')).toBe(printed);
    expect(check(html)).toMatchObject([{ kind: 'compile' }]);
  });
});

// Everything the editor offers must pass the check and print something sensible.
describe('the insert list of the template editor', () => {
  const fields = TEMPLATE_FIELD_TYPES.map((type, order) => ({
    id: `f${order}`, key: `${type}Feld`, type, label: `Feld ${order}`, required: false, width: 'full', order,
    ...(type === 'category' ? { categoryName: 'art', display: 'select' } : {}),
  }) as Field);
  const options = placeholderOptions(fields).map((option) => option.text);
  const payload = previewPayload(fields, '{}', 'de');
  const render = (html: string) => Handlebars.compile(html)(payload);

  it('covers every field that holds a value', () => {
    const inputs = fields.filter((field) => !['label', 'paragraph', 'divider'].includes(field.type));
    expect(inputs.filter((field) => !options.some((text) => text.includes(field.key)))).toEqual([]);
  });

  it.each(options)('offers %s, which passes the check and renders', (text) => {
    expect(checkTemplateFields({ html: text, fields }, Handlebars.parse).filter(isBlocking)).toEqual([]);
    const printed = render(text);
    expect(printed).not.toMatch(/\[object Object\]|undefined|NaN|true|false/);
    if (!text.startsWith('{{#if')) expect(printed).not.toBe('');
  });

  it('prints dates as dd.mm.yyyy', () => {
    const dates = options.filter((text) => /date/i.test(text));
    expect(dates).toEqual(['{{dateFeld}}', '{{contract.startDate}}', '{{contract.endDate}}', '{{document.date}}']);
    for (const text of dates) expect(render(text)).toMatch(/^\d{2}\.\d{2}\.\d{4}$/);
    expect(render('{{dateFeld}}')).toBe('01.02.2027');
  });
});
