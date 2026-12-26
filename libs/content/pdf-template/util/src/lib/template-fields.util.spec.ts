import Handlebars from 'handlebars';
import { describe, expect, it } from 'vitest';
import type { Field, FieldType } from '@okr/shared-models';
import {
  checkTemplateFields, insertAt, isBlocking, RESERVED_FIELD_KEYS, renamePlaceholder, standardPlaceholders, TEMPLATE_FIELD_TYPES, type TemplateFinding,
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
  });

  it('checks the arguments of helpers', () => {
    expect(kinds('{{formatAmount honorar}}{{formatAmount honrar}}')).toEqual([['unknown', 'honrar']]);
    expect(kinds('{{formatAmount (add honorar foo)}}{{multiply honorar bar}}')).toEqual([['unknown', 'foo'], ['unknown', 'bar']]);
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
    expect(kinds('{{{formatIban kunde}}}{{{formatIban payee.iban}}}')).toEqual([['raw', 'kunde'], ['raw', 'payee.iban']]);
    expect(kinds('{{{formatIban honrar}}}')).toEqual([['unknown', 'honrar']]);
    expect(kinds('{{{formatIban (formatReference recipient.name)}}}')).toEqual([['raw', 'recipient.name']]);
    expect(kinds('{{{assetUrl "logo"}}}{{{assetUrl kunde}}}')).toEqual([]);
  });

  it('exempts the helper assetUrl, not a block parameter of that name', () => {
    const html = '{{#with kunde as |assetUrl|}}{{{assetUrl}}}{{/with}}';
    expect(Handlebars.compile(html)({ kunde: '<b>' })).toBe('<b>');
    expect(kinds(html)).toEqual([['raw', 'assetUrl']]);
  });

  it('does not report loop variables', () => {
    expect(kinds('{{#each signatures}}{{{@index}}}{{/each}}{{{@root.honorar}}}')).toEqual([['raw', '@root.honorar']]);
  });
});

describe('checkTemplateFields: partials', () => {
  it('checks a partial where it is called', () => {
    expect(kinds('{{> kopf}}', { kopf: '{{foo}}' })).toEqual([['unknown', 'foo']]);
    expect(kinds('{{#each signatures}}{{> zeile}}{{/each}}', { zeile: '{{pattern}}' })).toEqual([]);
    expect(kinds('{{> adresse recipient}}{{> adresse sender}}', { adresse: '{{street}}{{honorar}}' })).toEqual([['unknown', 'honorar']]);
    expect(kinds('{{> name}}{{#each signatures}}{{> name}}{{/each}}', { name: '{{name}}' })).toEqual([['unknown', 'name']]);
    expect(kinds('{{#each signatures}}{{> zeile}}{{/each}}', { zeile: '{{../honorar}}' })).toEqual([['unknown', '../honorar']]);
  });

  it('checks a partial that nobody calls at the top level', () => {
    expect(kinds('', { kopf: '{{honorar}}{{foo}}' })).toEqual([['unknown', 'foo']]);
    expect(kinds('', { zeile: '{{pattern}}', liste: '{{#each signatures}}{{> zeile}}{{/each}}' })).toEqual([]);
  });

});

describe('checkTemplateFields: what a template must not use', () => {
  const partials = { a: '{{honorar}}', r: '{{#each signatures}}x{{/each}}' };
  /** the messages of the blocking findings that are neither `unknown` nor `raw` */
  const blocked = (html: string, own: Record<string, string> = partials) =>
    checkTemplateFields({ html: html + sig, partials: own, fields }, parse).flatMap((f) => (f.kind === 'compile' ? [f.message] : []));

  it.each([
    // partials
    ['{{#> r}}[{{honorar}}]{{/r}}', 'r'],
    ['{{#> r recipient}}{{street}}{{/r}}', 'r'],
    ['{{#> fehlt recipient}}{{street}}{{/fehlt}}', 'fehlt'],
    ['{{#> r}}{{#*inline "body"}}x{{/inline}}{{/r}}', 'r'],
    ['{{#*inline "z"}}x{{/inline}}', 'inline'],
    ['{{* foo}}', 'foo'],
    ['{{#*foo}}x{{/foo}}', 'foo'],
    ['{{> @partial-block}}', '@partial-block'],
    ['{{> (formatIban kunde)}}', 'partial'],
    ['{{> a honorar kunde}}', 'a'],
    ['{{> a titel=kunde}}', 'a'],
    ['{{> fehlt}}', 'fehlt'],
    // helpers that are not offered, and names that are no helper
    ['{{lookup this "honrar"}}', 'lookup'],
    ['{{lookup recipient "nme"}}', 'lookup'],
    ['{{#if (lookup this "honorar")}}x{{/if}}', 'lookup'],
    ['{{#lookup this "kunde"}}{{/lookup}}', 'lookup'],
    ['{{log honorar}}', 'log'],
    ['{{helperMissing honorar}}', 'helperMissing'],
    ['{{blockHelperMissing honorar}}', 'blockHelperMissing'],
    ['{{formatBetrag honorar}}', 'formatBetrag'],
    ['{{honorar kunde}}', 'honorar'],
    ['{{#honorar kunde}}x{{/honorar}}', 'honorar'],
    ['{{#if (honorar)}}x{{/if}}', 'honorar'],
    ['{{./formatIban kunde}}', './formatIban'],
    ['{{#each signatures as |s|}}{{s honorar}}{{/each}}', 's'],
    // block and inline mixed up
    ['{{if honorar}}', 'if'],
    ['{{unless honorar}}', 'unless'],
    ['{{each signatures}}', 'each'],
    ['{{with recipient}}', 'with'],
    ['{{ifEquals honorar 1}}', 'ifEquals'],
    ['{{#if (ifEquals honorar 1)}}x{{/if}}', 'ifEquals'],
    ['{{#formatIban kunde}}{{/formatIban}}', 'formatIban'],
    ['{{^formatIban kunde}}{{/formatIban}}', 'formatIban'],
    ['{{#if honorar}}{{else formatIban kunde}}{{/if}}', 'formatIban'],
    ['{{#kunde}}x{{/kunde}}', 'kunde'],
    ['{{^mitSpesen}}x{{/mitSpesen}}', 'mitSpesen'],
    ['{{#signatures}}{{name}}{{/signatures}}', 'signatures'],
    // number of arguments and of block parameters
    ['{{#if}}x{{/if}}', 'if'],
    ['{{#if honorar kunde}}x{{/if}}', 'if'],
    ['{{#with}}{{name}}{{/with}}', 'with'],
    ['{{#each}}{{name}}{{/each}}', 'each'],
    ['{{#ifEquals honorar}}x{{/ifEquals}}', 'ifEquals'],
    ['{{add honorar}}', 'add'],
    ['{{formatIban}}', 'formatIban'],
    ['{{#if honorar as |x|}}{{x}}{{/if}}', 'if'],
    ['{{#with recipient as |x y|}}{{y}}{{/with}}', 'with'],
    ['{{^with recipient as |x|}}{{x}}{{/with}}', 'with'],
    // a value with parts, printed as text
    ['{{recipient}}', 'recipient'],
    ['{{{recipient}}}', 'recipient'],
    ['{{payee}}', 'payee'],
    ['{{signatures}}', 'signatures'],
    ['{{this}}', 'this'],
    ['{{#each signatures}}{{this}}{{/each}}', 'this'],
    ['{{formatIban recipient}}', 'recipient'],
  ])('blocks %s and names %s', (html, name) => {
    const messages = blocked(html);
    expect(messages).toHaveLength(1);
    expect(messages[0].split(' ')).toContain(name);
    // nothing else is said about the blocked construct
    expect(kinds(html, partials)).toHaveLength(1);
  });

  // The values are already printed: formatDate would swap day and month, formatMoney divide by 100.
  it.each([
    ['{{formatDate contract.startDate "de-CH"}}', 'formatDate', 'already formatted'],
    ['{{formatDate contract.startDate}}', 'formatDate', 'already formatted'],
    ['{{#if (formatDate kunde "de-CH")}}x{{/if}}', 'formatDate', 'already formatted'],
    ['{{#formatDate kunde "de-CH"}}{{/formatDate}}', 'formatDate', 'already formatted'],
    ['{{{formatDate kunde "de-CH"}}}', 'formatDate', 'already formatted'],
    ['{{formatMoney honorar "CHF"}}', 'formatMoney', 'formatAmount'],
    ['{{formatMoney honorar}}', 'formatMoney', 'formatAmount'],
    ['{{multiply (formatMoney honorar "CHF") 2}}', 'formatMoney', 'formatAmount'],
  ])('blocks %s and says what to do instead', (html, name, hint) => {
    expect(blocked(html)).toEqual([expect.stringContaining(name)]);
    expect(blocked(html)).toEqual([expect.stringContaining(hint)]);
    expect(kinds(html)).toHaveLength(1);
    expect(RESERVED_FIELD_KEYS).toContain(name);
    expect(checkTemplateFields({ html, fields: [] }, parse)).toEqual([]);
  });

  it('gives the line, and no warnings', () => {
    expect(checkTemplateFields({ html: '<p>\n{{> fuss}}', fields }, parse))
      .toEqual([{ kind: 'compile', message: expect.stringContaining('fuss'), line: 2 }]);
  });

  it('blocks a partial that reaches itself, whatever stands around the call', () => {
    expect(blocked('{{> a}}', { a: '{{> a}}' })).toEqual([expect.stringContaining('a')]);
    expect(blocked('', { a: '{{#if honorar}}{{> a}}{{/if}}' })).toHaveLength(1);
    expect(blocked('{{> a}}', { a: '{{> b}}', b: '{{#each signatures}}{{> a}}{{/each}}' })).toHaveLength(2);
    expect(blocked('{{> a}}', { a: '{{> b}}', b: '{{> b}}' })).toEqual([expect.stringContaining('partial b ')]);
  });

  it('checks partials too', () => {
    expect(blocked('{{> k}}', { k: '{{> fuss}}' })).toEqual([expect.stringContaining('fuss')]);
    expect(blocked('', { k: '{{log honorar}}' })).toEqual([expect.stringContaining('log')]);
  });

  it('does not call a partial missing that only does not compile', () => {
    expect(blocked('{{> k}}', { k: '{{#if}' })).toEqual([expect.stringMatching(/^k: /)]);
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
    expect(unused('{{> k this}}', { k: '{{honorar}}{{kunde}}{{mitSpesen}}' })).toEqual([]);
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

  it('renames inside forms that the check blocks', () => {
    expect(rename('{{lookup honorar "x"}}{{#> r honorar}}{{honorar}}{{/r}}{{> r x=honorar}}{{#*inline "z"}}{{honorar}}{{/inline}}{{#formatIban honorar}}{{honorar}}{{/formatIban}}{{* foo honorar}}'))
      .toBe('{{lookup betrag "x"}}{{#> r betrag}}{{betrag}}{{/r}}{{> r x=betrag}}{{#*inline "z"}}{{betrag}}{{/inline}}{{#formatIban betrag}}{{betrag}}{{/formatIban}}{{* foo betrag}}');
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

describe('insertAt', () => {
  it('inserts at the cursor and gives the place after it', () => {
    expect(insertAt('ab', 1, 1, '{{x}}')).toEqual({ text: 'a{{x}}b', caret: 6 });
  });

  it('replaces a selection', () => {
    expect(insertAt('abcd', 1, 3, 'X')).toEqual({ text: 'aXd', caret: 2 });
  });

  it('inserts at the end when the text has become shorter than the stored place', () => {
    expect(insertAt('ab', 9, 12, 'X')).toEqual({ text: 'abX', caret: 3 });
  });
});
