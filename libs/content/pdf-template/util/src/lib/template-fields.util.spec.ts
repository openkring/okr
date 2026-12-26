import Handlebars from 'handlebars';
import { describe, expect, it } from 'vitest';
import type { Field, FieldType } from '@okr/shared-models';
import {
  checkTemplateFields, isBlocking, RESERVED_FIELD_KEYS, renamePlaceholder, standardPlaceholders, TEMPLATE_FIELD_TYPES, type TemplateFinding,
} from './template-fields.util';

const parse = Handlebars.parse;
const field = (key: string, type: FieldType) => ({ id: key, key, type, label: key, required: false, width: 'full', order: 0 }) as Field;
const fields = [field('honorar', 'number'), field('mitSpesen', 'checkbox'), field('kunde', 'person')];
const sig = '{{#each signatures}}{{name}}{{/each}}';

const nameOf = (f: TemplateFinding) => ('name' in f ? f.name : undefined);
const kinds = (html: string, partials: Record<string, string> = {}) =>
  checkTemplateFields({ html: html + sig, partials, fields }, parse).filter((f) => f.kind !== 'unused').map((f) => [f.kind, nameOf(f)]);
const unused = (html: string, partials: Record<string, string> = {}) =>
  checkTemplateFields({ html, partials, fields }, parse).filter((f) => f.kind === 'unused').map(nameOf);

describe('checkTemplateFields: names', () => {
  it('accepts fields and standard values', () => {
    expect(kinds('{{honorar}} {{recipient.name}}')).toEqual([]);
    expect(kinds('{{payee.anything}}{{kunde}}')).toEqual([]);
    expect(kinds('{{this.honorar}}{{./honorar}}{{@root.honorar}}{{[honorar]}}{{"honorar"}}')).toEqual([]);
  });

  it('reports a name that is neither', () => {
    expect(kinds('{{honrar}}')).toEqual([['unknown', 'honrar']]);
    expect(kinds('{{recipient.nme}}')).toEqual([['unknown', 'recipient.nme']]);
    expect(kinds('{{@root.honrar}}')).toEqual([['unknown', '@root.honrar']]);
    expect(kinds('{{@honorar}}')).toEqual([['unknown', '@honorar']]);
    expect(kinds('{{toString}}{{constructor}}')).toEqual([['unknown', 'toString'], ['unknown', 'constructor']]);
  });

  it('gives a person field no parts', () => {
    expect(kinds('{{kunde.name}}')).toEqual([['unknown', 'kunde.name']]);
  });

  it('does not accept the key of a display field, which never has a value', () => {
    const result = checkTemplateFields({ html: '{{titel}}' + sig, fields: [field('titel', 'label')] }, parse);
    expect(result).toEqual([{ kind: 'unknown', name: 'titel', line: 1 }]);
  });

  it('gives the line, and each finding of a line once', () => {
    const result = checkTemplateFields({ html: `${sig}{{honorar}}{{mitSpesen}}{{kunde}}\n{{foo}}{{foo}}\n{{foo}}`, fields }, parse);
    expect(result).toEqual([{ kind: 'unknown', name: 'foo', line: 2 }, { kind: 'unknown', name: 'foo', line: 3 }]);
  });

  it('returns nothing without fields', () => {
    expect(checkTemplateFields({ html: '{{foo}}' }, parse)).toEqual([]);
    expect(checkTemplateFields({ html: '{{#if a}}', fields: [] }, parse)).toEqual([]);
  });
});

describe('checkTemplateFields: blocks', () => {
  it('checks each against the item', () => {
    expect(kinds('{{#each signatures}}{{pattern}}{{../honorar}}{{@index}}{{/each}}')).toEqual([]);
    expect(kinds('{{#each signatures}}{{honorar}}{{/each}}')).toEqual([['unknown', 'honorar']]);
    expect(kinds('{{#each signatures}}{{else}}{{honorar}}{{/each}}')).toEqual([]);
    expect(kinds('{{#signatures}}{{name}}{{honorar}}{{/signatures}}')).toEqual([['unknown', 'honorar']]);
    expect(kinds('{{signatures.length}}{{signatures.[0].name}}{{signatures.0.nme}}')).toEqual([['unknown', 'signatures.0.nme']]);
  });

  it('knows block parameters', () => {
    expect(kinds('{{#each signatures as |s|}}{{s.name}}{{s.nme}}{{/each}}')).toEqual([['unknown', 's.nme']]);
    expect(kinds('{{#each signatures as |s i|}}{{i}}{{/each}}{{i}}')).toEqual([['unknown', 'i']]);
  });

  it('checks with against its argument', () => {
    expect(kinds('{{#with sender}}{{street}}{{/with}}')).toEqual([]);
    expect(kinds('{{#with sender}}{{honorar}}{{../honorar}}{{/with}}')).toEqual([['unknown', 'honorar']]);
  });

  it('keeps the place inside if and other helpers', () => {
    expect(kinds('{{#if mitSpesen}}x{{else}}{{foo}}{{/if}}')).toEqual([['unknown', 'foo']]);
    expect(kinds('{{#each signatures}}{{#if name}}{{../honorar}}{{/if}}{{/each}}')).toEqual([]);
    expect(kinds('{{#ifEquals honorar 1}}{{honorar}}{{else if foo}}{{kunde}}{{/ifEquals}}')).toEqual([['unknown', 'foo']]);
    expect(kinds('{{#mitSpesen}}{{honorar}}{{/mitSpesen}}{{^mitSpesen}}{{honorar}}{{/mitSpesen}}')).toEqual([]);
  });

  it('checks the arguments of helpers', () => {
    expect(kinds('{{formatAmount honorar}}{{formatAmount honrar}}')).toEqual([['unknown', 'honrar']]);
    expect(kinds('{{formatAmount (add honorar foo)}}{{formatMoney honorar currency=bar}}')).toEqual([['unknown', 'foo'], ['unknown', 'bar']]);
    expect(kinds('{{formatBetrag honorar}}')).toEqual([['unknown', 'formatBetrag']]);
  });
});

describe('checkTemplateFields: raw', () => {
  it('reports a value that is written as HTML', () => {
    expect(kinds('{{{honorar}}}')).toEqual([['raw', 'honorar']]);
    expect(kinds('{{&honorar}}')).toEqual([['raw', 'honorar']]);
    expect(kinds('{{{recipient.name}}}')).toEqual([['raw', 'recipient.name']]);
    expect(kinds('{{{honrar}}}')).toEqual([['unknown', 'honrar']]);
  });

  it('reports a value that a helper hands on as HTML, but not assetUrl', () => {
    expect(kinds('{{{formatIban kunde}}}')).toEqual([['raw', 'kunde']]);
    expect(kinds('{{{formatIban (lookup recipient "name")}}}')).toEqual([['raw', 'recipient']]);
    expect(kinds('{{{assetUrl "logo"}}}{{{assetUrl kunde}}}')).toEqual([]);
  });
});

describe('checkTemplateFields: raw output of blocks', () => {
  const env = Handlebars.create();
  env.registerHelper('formatIban', (value: unknown) => String(value));
  const print = (html: string) => env.compile(html)({ kunde: '<b>' });

  it.each([
    ['{{#formatIban kunde}}{{/formatIban}}', 'kunde'],
    ['{{^formatIban kunde}}{{/formatIban}}', 'kunde'],
    ['{{#if x}}{{else formatIban kunde}}{{/if}}', 'kunde'],
    ['{{#formatIban (lookup this "kunde")}}{{/formatIban}}', 'this'],
    ['{{#formatIban @root.kunde}}{{/formatIban}}', '@root.kunde'],
    ['{{#lookup this "kunde"}}{{/lookup}}', 'this'],
  ])('reports %s, which Handlebars prints raw', (html, name) => {
    expect(print(html)).toBe('<b>');
    expect(kinds(html).filter(([kind]) => kind === 'raw')).toEqual([['raw', name]]);
  });

  it.each([
    '{{#kunde}}{{/kunde}}', '{{^kunde}}{{/kunde}}', '{{#kunde}}{{this}}{{/kunde}}', '{{#if kunde}}{{kunde}}{{/if}}', '{{#unless kunde}}{{/unless}}',
    '{{#with kunde}}{{this}}{{/with}}', '{{#each signatures}}{{name}}{{/each}}',
  ])('accepts %s, which prints nothing raw', (html) => {
    expect(print(html)).not.toContain('<b>');
    expect(kinds(html)).toEqual([]);
  });

  it('accepts ifEquals, assetUrl and @data in a block', () => {
    expect(kinds('{{#ifEquals kunde "x"}}y{{/ifEquals}}{{#assetUrl kunde}}{{/assetUrl}}')).toEqual([]);
    expect(kinds('{{#each signatures}}{{#add @index 1}}{{/add}}{{/each}}')).toEqual([]);
  });

  it('exempts the helper assetUrl, not a block parameter of that name', () => {
    expect(env.compile('{{#with kunde as |assetUrl|}}{{{assetUrl}}}{{/with}}')({ kunde: '<b>' })).toBe('<b>');
    expect(kinds('{{#with kunde as |assetUrl|}}{{{assetUrl}}}{{/with}}')).toEqual([['raw', 'assetUrl']]);
    expect(kinds('{{{assetUrl "logo"}}}')).toEqual([]);
  });
});

describe('checkTemplateFields: partials', () => {
  it('checks a partial where it is called', () => {
    expect(kinds('{{> kopf}}', { kopf: '{{foo}}' })).toEqual([['unknown', 'foo']]);
    expect(kinds('{{#each signatures}}{{> zeile}}{{/each}}', { zeile: '{{pattern}}' })).toEqual([]);
    expect(kinds('{{> adresse recipient}}{{> adresse sender}}', { adresse: '{{street}}{{honorar}}' })).toEqual([['unknown', 'honorar']]);
    expect(kinds('{{> kopf titel=kunde}}', { kopf: '{{titel}}{{honorar}}' })).toEqual([]);
    expect(kinds('{{#each signatures}}{{> zeile}}{{/each}}', { zeile: '{{../honorar}}' })).toEqual([['unknown', '../honorar']]);
  });

  it('checks a partial that nobody calls at the top level', () => {
    expect(kinds('', { kopf: '{{honorar}}{{foo}}' })).toEqual([['unknown', 'foo']]);
    expect(kinds('', { zeile: '{{pattern}}', liste: '{{#each signatures}}{{> zeile}}{{/each}}' })).toEqual([]);
  });

  it('stops when partials call each other', () => {
    expect(kinds('{{> a}}', { a: '{{> b}}{{foo}}', b: '{{> a}}' })).toEqual([['unknown', 'foo']]);
    expect(kinds('{{> a}}', { a: '{{> a x=this}}{{foo}}' })).toEqual([['unknown', 'foo']]);
    expect(kinds('', { a: '{{> a}}{{foo}}' })).toEqual([['unknown', 'foo']]);
  });

  it('checks inline partials that nobody calls, where they are written', () => {
    expect(kinds('{{#*inline "z"}}{{foo}}{{{kunde}}}{{/inline}}')).toEqual([['unknown', 'foo'], ['raw', 'kunde']]);
    expect(kinds('{{#each signatures}}{{#*inline "z"}}{{pattern}}{{../honorar}}{{/inline}}{{/each}}')).toEqual([]);
    expect(kinds('', { k: '{{#*inline "z"}}{{foo}}{{/inline}}' })).toEqual([['unknown', 'foo']]);
  });

  it('checks a partial that only an uncalled inline partial calls in the place of that call', () => {
    const list = '{{#*inline "liste"}}{{#each signatures}}{{> zeile}}{{/each}}{{/inline}}';
    expect(kinds('{{#*inline "zeile"}}{{pattern}}{{/inline}}' + list)).toEqual([]);
    expect(kinds(list, { zeile: '{{pattern}}' })).toEqual([]);
  });

  it('understands inline partials', () => {
    expect(kinds('{{#*inline "z"}}{{pattern}}{{/inline}}{{#each signatures}}{{> z}}{{/each}}')).toEqual([]);
    expect(kinds('{{#> rahmen}}{{foo}}{{/rahmen}}', { rahmen: '<b>{{> @partial-block}}</b>' })).toEqual([['unknown', 'foo']]);
  });
});

describe('checkTemplateFields: missing partials', () => {
  const check = (html: string, partials: Record<string, string> = {}) => checkTemplateFields({ html: html + sig, partials, fields }, parse);
  const missing = (html: string, partials: Record<string, string> = {}) => check(html, partials).filter((f) => f.kind === 'compile');

  it('reports a call to a partial that does not exist, and gives no warnings', () => {
    const result = check('<p>\n{{> fuss}}');
    expect(result).toEqual([{ kind: 'compile', message: expect.stringContaining('fuss'), line: 2 }]);
    expect(isBlocking(result[0])).toBe(true);
  });

  it('reports it when another partial makes the call', () => {
    expect(missing('{{> kopf}}', { kopf: '{{> fuss}}' })).toEqual([{ kind: 'compile', message: expect.stringContaining('fuss') }]);
  });

  it('accepts a partial block, which prints its fallback', () => {
    expect(missing('{{#> fuss}}{{honorar}}{{/fuss}}')).toEqual([]);
  });

  it('accepts @partial-block', () => {
    expect(missing('{{#> rahmen}}x{{/rahmen}}', { rahmen: '<b>{{> @partial-block}}</b>' })).toEqual([]);
  });

  it('accepts inline partials, also in the partial that is called', () => {
    expect(missing('{{#*inline "z"}}x{{/inline}}{{> z}}')).toEqual([]);
    expect(missing('{{#> rahmen}}{{#*inline "z"}}x{{/inline}}{{/rahmen}}', { rahmen: '{{> z}}' })).toEqual([]);
  });

  it('reports a name that is only known when the document is made', () => {
    const result = check('\n{{> (lookup recipient "name")}}');
    expect(result).toEqual([{ kind: 'compile', message: expect.stringContaining('partial'), line: 2 }]);
    expect(missing('{{#> (lookup recipient "name")}}x{{/undefined}}')).toHaveLength(1);
    expect(missing('{{> kopf}}', { kopf: '{{> (lookup recipient "name")}}' })).toHaveLength(1);
  });
});

describe('checkTemplateFields: whole text', () => {
  it('reports text that does not compile, and nothing else', () => {
    const result = checkTemplateFields({ html: '<p>\n{{#if a}}', fields }, parse);
    expect(result).toEqual([{ kind: 'compile', message: expect.any(String), line: 2 }]);
    expect(checkTemplateFields({ html: '{{#if a}}\n{{/each}}', fields }, parse)).toMatchObject([{ kind: 'compile', line: 1 }]);
  });

  it('names the partial that does not compile and gives no warnings', () => {
    const result = checkTemplateFields({ html: '{{foo}}', partials: { kopf: '{{#if}' }, fields }, parse);
    expect(result).toEqual([
      { kind: 'compile', message: expect.stringMatching(/^kopf: /) },
      { kind: 'unknown', name: 'foo', line: 1 },
    ]);
  });

  it('reports unused fields and missing signatures', () => {
    expect(checkTemplateFields({ html: 'x', fields }, parse).map((f) => f.kind)).toEqual(['unused', 'unused', 'unused', 'noSignatures']);
  });

  it('counts conditions, arguments and partials as use', () => {
    expect(unused('{{#if mitSpesen}}{{formatAmount honorar}}{{/if}}{{> k}}', { k: '{{kunde}}' })).toEqual([]);
    expect(unused('{{#each signatures}}{{honorar}}{{../kunde}}{{/each}}{{!-- mitSpesen --}}')).toEqual(['honorar', 'mitSpesen']);
    expect(unused('{{> k x=1}}', { k: '{{honorar}}{{kunde}}{{mitSpesen}}' })).toEqual([]);
  });

  it('never calls a display field unused', () => {
    const display = [field('a', 'label'), field('b', 'paragraph'), field('c', 'divider')];
    expect(checkTemplateFields({ html: sig, fields: display }, parse)).toEqual([]);
  });

  it('blocks on unknown, raw and compile only', () => {
    expect(isBlocking({ kind: 'unknown', name: 'x' })).toBe(true);
    expect(isBlocking({ kind: 'raw', name: 'x' })).toBe(true);
    expect(isBlocking({ kind: 'compile', message: 'x' })).toBe(true);
    expect(isBlocking({ kind: 'unused', name: 'x' })).toBe(false);
    expect(isBlocking({ kind: 'noSignatures' })).toBe(false);
  });
});

describe('renamePlaceholder', () => {
  const rename = (source: string) => renamePlaceholder(source, 'honorar', 'betrag', parse);

  it('renames placeholders, conditions and arguments, not plain text', () => {
    expect(rename('{{honorar}} honorar {{#if honorar}}{{formatAmount honorar}}{{/if}}'))
      .toBe('{{betrag}} honorar {{#if betrag}}{{formatAmount betrag}}{{/if}}');
  });

  it('renames every way of writing the path', () => {
    expect(rename('{{~ honorar ~}}{{{honorar}}}{{&honorar}}{{this.honorar}}{{./honorar}}{{@root.honorar}}{{[honorar]}}{{"honorar"}}'))
      .toBe('{{~ betrag ~}}{{{betrag}}}{{&betrag}}{{this.betrag}}{{./betrag}}{{@root.betrag}}{{[betrag]}}{{"betrag"}}');
  });

  it('renames the closing tag of a block', () => {
    expect(rename('{{#honorar}}x{{/honorar}}{{^honorar}}y{{/honorar}}')).toBe('{{#betrag}}x{{/betrag}}{{^betrag}}y{{/betrag}}');
    expect(rename('{{#honorar}}x{{else}}y{{~/ honorar ~}}')).toBe('{{#betrag}}x{{else}}y{{~/ betrag ~}}');
  });

  it('leaves other names of the same spelling alone', () => {
    const same = '{{recipient.honorar}}{{#each signatures as |honorar|}}{{honorar.name}}{{/each}}{{#each signatures}}{{honorar}}{{/each}}'
      + '{{formatDate x honorar=1}}{{formatIban "honorar"}}{{!-- honorar --}}\\{{honorar}}';
    expect(rename(same)).toBe(same);
    expect(rename('{{#each signatures as |honorar|}}{{../honorar}}{{/each}}')).toBe('{{#each signatures as |honorar|}}{{../betrag}}{{/each}}');
  });

  it('finds the position on every line, whatever the line ends', () => {
    for (const eol of ['\n', '\r\n', '\r']) {
      expect(rename(['ä 😀', '  {{honorar}}', '{{formatAmount', ' honorar}}{{honorar}}'].join(eol)))
        .toBe(['ä 😀', '  {{betrag}}', '{{formatAmount', ' betrag}}{{betrag}}'].join(eol));
    }
  });

  it('returns text that does not compile unchanged', () => {
    expect(rename('{{honorar}}{{#if')).toBe('{{honorar}}{{#if');
  });
});

describe('names and types', () => {
  it('offers standard values that the check accepts', () => {
    const placeholders = standardPlaceholders();
    expect(placeholders).toContain('recipient.name');
    expect(placeholders).toContain('document.date');
    expect(kinds(placeholders.map((p) => `{{${p}}}`).join(''))).toEqual([]);
  });

  it('reserves the standard names and the helpers', () => {
    for (const key of ['recipient', 'contact', 'sender', 'contract', 'document', 'signatures', 'payee', 'formatAmount', 'if', 'this', 'helperMissing']) {
      expect(RESERVED_FIELD_KEYS).toContain(key);
    }
    expect(new Set(RESERVED_FIELD_KEYS).size).toBe(RESERVED_FIELD_KEYS.length);
  });

  it('leaves out the types that must not be in a contract', () => {
    for (const type of ['file', 'images', 'signature', 'password', 'ssn', 'rating', 'course', 'avatar', 'implicit'] as FieldType[]) {
      expect(TEMPLATE_FIELD_TYPES).not.toContain(type);
    }
    expect(TEMPLATE_FIELD_TYPES).toHaveLength(16);
  });
});
