import { describe, expect, it } from 'vitest';
import type { Field } from '@okr/shared-models';
import { carryOverAnswers, checkAnswers, exampleAnswers, printAnswers, type PrintLookups } from './template-answers.util';
import { TEMPLATE_FIELD_TYPES } from './template-fields.util';

const TODAY = '20261226';
const field = (type: string, key: string, more: Record<string, unknown> = {}) =>
  ({ id: `id-${key}`, key, type, label: key, required: false, width: 'full', order: 0, ...more }) as unknown as Field;
const text = (key: string, more = {}) => field('text', key, more);
const requiredText = (key: string) => text(key, { required: true });
const number = (key: string, more = {}) => field('number', key, more);
const date = (key: string, more = {}) => field('date', key, more);
const checkbox = (key: string, more = {}) => field('checkbox', key, more);
const person = (key: string, more = {}) => field('person', key, more);
const category = (key: string, more = {}) => field('category', key, { categoryName: 'art', ...more });
const boxes = (key: string, more = {}) => category(key, { display: 'checkboxes', ...more });
const shownWhen = (controller: string, shown: Field) =>
  ({ ...shown, order: 1, visibleIf: { match: 'all', conditions: [{ fieldId: `id-${controller}`, op: 'isChecked' }] } }) as Field;

const lookups: PrintLookups = {
  categoryLabel: (name, value) => `${name}:${value}`,
  countryName: (code) => (code === 'CH' ? 'Schweiz' : ''),
};
const check = (fields: Field[], raw: unknown) => checkAnswers(fields, raw, TODAY);
const VALUE_TYPES = TEMPLATE_FIELD_TYPES.filter((type) => !['label', 'paragraph', 'divider'].includes(type));

describe('checkAnswers', () => {
  it('keeps only known keys', () => {
    expect(check([requiredText('titel')], { titel: 'A', fremd: 'x' })).toEqual({ answers: { titel: 'A' }, invalidKeys: [] });
    expect(check([field('label', 'info')], { info: 'x' })).toEqual({ answers: {}, invalidKeys: [] });
  });

  it('reports a missing required answer', () => {
    expect(check([requiredText('titel')], {}).invalidKeys).toEqual(['titel']);
    expect(check([checkbox('ok', { required: true })], { ok: false }).invalidKeys).toEqual(['ok']);
    expect(check([boxes('arten', { required: true })], { arten: [] }).invalidKeys).toEqual(['arten']);
  });

  it('ignores a hidden field', () => {
    const fields = [checkbox('a'), shownWhen('a', requiredText('b'))];
    expect(check(fields, { a: false, b: 'alt' })).toEqual({ answers: { a: false }, invalidKeys: [] });
    expect(check(fields, { a: true })).toEqual({ answers: { a: true }, invalidKeys: ['b'] });
    // a value of the wrong type does not open the condition
    expect(check(fields, { a: 'true', b: 'alt' })).toEqual({ answers: {}, invalidKeys: ['a'] });
  });

  it('accepts anything as raw', () => {
    for (const raw of [null, undefined, 'x', 7, true, [], ['a'], () => 1]) {
      expect(check([text('t'), text('length')], raw)).toEqual({ answers: {}, invalidKeys: [] });
    }
  });

  it('takes own keys only and does not touch prototypes', () => {
    const raw = JSON.parse('{"__proto__":{"titel":"böse","polluted":1},"constructor":{"prototype":{"polluted":1}}}');
    const result = check([text('titel')], raw);
    expect(result).toEqual({ answers: {}, invalidKeys: [] });
    expect(Object.getPrototypeOf(result.answers)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it.each(VALUE_TYPES)('makes a value of the wrong type invalid: %s', (type) => {
    const f = field(type, 'x', { categoryName: 'art' });
    const wrongValues = [{}, { trim: 1 }, [], ['a'], type === 'checkbox' ? 'true' : true, type === 'number' ? '7' : 7, ...(type === 'number' ? [NaN, Infinity] : [])];
    for (const wrong of wrongValues) {
      expect(check([f], { x: wrong })).toEqual({ answers: {}, invalidKeys: ['x'] });
    }
  });

  it('drops an empty optional answer', () => {
    for (const type of VALUE_TYPES) {
      for (const empty of ['', null, undefined]) {
        expect(check([field(type, 'x')], { x: empty })).toEqual({ answers: {}, invalidKeys: [] });
      }
    }
    expect(check([boxes('x')], { x: [] })).toEqual({ answers: {}, invalidKeys: [] });
  });

  it('applies the validators of the form', () => {
    expect(check([number('n', { min: 5 })], { n: 4 }).invalidKeys).toEqual(['n']);
    expect(check([field('email', 'e')], { e: 'keine' }).invalidKeys).toEqual(['e']);
    expect(check([field('iban', 'i')], { i: 'CH00' }).invalidKeys).toEqual(['i']);
    expect(check([number('n')], { n: 0 })).toEqual({ answers: { n: 0 }, invalidKeys: [] });
  });

  it('refuses what would not print', () => {
    for (const d of ['im Mai', '20260230', '20260000', '2026-12-31', '99991231']) {
      expect(check([date('d')], { d }).invalidKeys).toEqual(['d']);
    }
    expect(check([field('time', 't')], { t: '25:00' }).invalidKeys).toEqual(['t']);
    expect(check([field('time', 't')], { t: '08:3' }).invalidKeys).toEqual(['t']);
    expect(check([field('country', 'c')], { c: 'ZZ' }).invalidKeys).toEqual(['c']);
    expect(check([number('n', { integer: true })], { n: 1.5 }).invalidKeys).toEqual(['n']);
  });

  it('makes a type that a template cannot use invalid', () => {
    expect(check([field('signature', 's'), field('dropdown', 'alt')], { s: 'x' })).toEqual({ answers: {}, invalidKeys: ['s', 'alt'] });
  });

  it('keeps the key of a picked record', () => {
    expect(check([person('kunde')], { kunde: 'Anna Muster', kundeKey: 'p1' }).answers).toEqual({ kunde: 'Anna Muster', kundeKey: 'p1' });
    expect(check([person('kunde')], { kunde: 'Anna Muster', kundeKey: '' }).answers).toEqual({ kunde: 'Anna Muster' });
    expect(check([person('kunde')], { kunde: '', kundeKey: 'p1' }).answers).toEqual({});
    expect(check([person('kunde')], { kunde: 'Anna Muster', kundeKey: {} })).toEqual({ answers: { kunde: 'Anna Muster' }, invalidKeys: ['kundeKey'] });
    expect(check([text('kunde')], { kunde: 'Anna', kundeKey: 'p1' }).answers).toEqual({ kunde: 'Anna' });
  });

  it('leaves <key>Key and <key>Other to a field of that name', () => {
    expect(check([person('kunde'), number('kundeKey')], { kunde: 'Anna', kundeKey: 3 }).answers).toEqual({ kunde: 'Anna', kundeKey: 3 });
    expect(check([category('a', { allowOther: true }), text('aOther')], { a: 'other' })).toEqual({ answers: { a: 'other' }, invalidKeys: [] });
  });

  it('keeps the free text only while «other» is chosen, and requires it then', () => {
    const f = category('a', { allowOther: true });
    expect(check([f], { a: 'other', aOther: 'Pacht' }).answers).toEqual({ a: 'other', aOther: 'Pacht' });
    expect(check([f], { a: 'miete', aOther: 'Pacht' }).answers).toEqual({ a: 'miete' });
    for (const aOther of [undefined, ' ', {}, 'x'.repeat(501)]) {
      expect(check([f], { a: 'other', aOther })).toEqual({ answers: { a: 'other' }, invalidKeys: ['aOther'] });
    }
    expect(check([category('a')], { a: 'other', aOther: 'Pacht' }).answers).toEqual({ a: 'other' });
    expect(check([boxes('a', { allowOther: true })], { a: ['x', 'other'], aOther: 'Pacht' }).answers).toEqual({ a: ['x', 'other'], aOther: 'Pacht' });
  });

  it('refuses a list with something other than text in it', () => {
    expect(check([boxes('a')], { a: ['x', { y: 1 }] }).invalidKeys).toEqual(['a']);
    expect(check([boxes('a')], { a: 'x' }).invalidKeys).toEqual(['a']);
  });
});

describe('printAnswers', () => {
  const print = (fields: Field[], answers: Record<string, unknown>) => printAnswers(fields, answers, lookups);

  it('prints dates, numbers, checkboxes and names', () => {
    expect(print([date('beginn')], { beginn: '20261231' })).toEqual({ beginn: '31.12.2026' });
    expect(print([number('honorar'), text('notiz')], { honorar: 0 })).toEqual({ honorar: 0, notiz: '' });
    expect(print([checkbox('mitSpesen')], {})).toEqual({ mitSpesen: false });
    expect(print([checkbox('mitSpesen')], { mitSpesen: true })).toEqual({ mitSpesen: true });
    expect(print([person('kunde')], { kunde: 'Anna Muster', kundeKey: 'p1' })).toEqual({ kunde: 'Anna Muster' });
  });

  it('prints time and country', () => {
    expect(print([field('time', 'um'), field('country', 'land')], { um: '08:30', land: 'CH' })).toEqual({ um: '08:30', land: 'Schweiz' });
  });

  it('prints the label of a category', () => {
    expect(print([category('a')], { a: 'miete' })).toEqual({ a: 'art:miete' });
    expect(print([boxes('a')], { a: ['miete', 'kauf'] })).toEqual({ a: 'art:miete, art:kauf' });
  });

  it('prints the free text of «other»', () => {
    expect(print([category('a', { allowOther: true })], { a: 'other', aOther: 'Pacht' })).toEqual({ a: 'Pacht' });
    expect(print([boxes('a', { allowOther: true })], { a: ['miete', 'other'], aOther: 'Pacht' })).toEqual({ a: 'art:miete, Pacht' });
    expect(print([category('a', { allowOther: true })], { a: 'other' })).toEqual({ a: '' });
    // without free text it is an item of the list like any other
    expect(print([category('a')], { a: 'other' })).toEqual({ a: 'art:other' });
  });

  it('has a value for every input field, and none for the others', () => {
    const fields = TEMPLATE_FIELD_TYPES.map((type) => field(type, type));
    const expected = Object.fromEntries(VALUE_TYPES.map((type) => [type, type === 'checkbox' ? false : '']));
    expect(print(fields, {})).toEqual(expected);
    // never an object, whatever the answers hold
    expect(print(fields, Object.fromEntries(TEMPLATE_FIELD_TYPES.map((type) => [type, { a: 1 }])))).toEqual(expected);
  });

  it('does not escape', () => {
    expect(print([text('t')], { t: '<b>&' })).toEqual({ t: '<b>&' });
  });
});

describe('carryOverAnswers', () => {
  it('drops an answer whose field is gone or changed', () => {
    expect(carryOverAnswers([date('beginn')], { beginn: 'im Mai', alt: 'x' })).toEqual({});
    expect(carryOverAnswers([text('t', { maxLength: 3 }), number('n')], { t: 'lang', n: 5 })).toEqual({ n: 5 });
  });

  it('keeps the key of a picked record and the free text', () => {
    const previous = { kunde: 'Anna', kundeKey: 'p1', a: 'other', aOther: 'Pacht' };
    expect(carryOverAnswers([person('kunde'), category('a', { allowOther: true })], previous)).toEqual(previous);
    expect(carryOverAnswers([text('kunde')], previous)).toEqual({ kunde: 'Anna' });
  });

  it('keeps the answer of a field that is hidden now', () => {
    expect(carryOverAnswers([checkbox('a'), shownWhen('a', text('b'))], { a: false, b: 'x' })).toEqual({ a: false, b: 'x' });
  });
});

describe('exampleAnswers', () => {
  it.each(VALUE_TYPES)('passes the check: %s', (type) => {
    for (const required of [true, false]) {
      const fields = [field(type, 'x', { categoryName: 'art', required })];
      const example = exampleAnswers(fields);
      expect(example).toHaveProperty('x');
      expect(check(fields, example)).toEqual({ answers: example, invalidKeys: [] });
    }
  });

  it('has nothing for display fields', () => {
    expect(exampleAnswers([field('label', 'a'), field('paragraph', 'b'), field('divider', 'c')])).toEqual({});
  });

  it('respects the limits of a field', () => {
    const fields = [
      text('kurz', { label: 'Bemerkung', maxLength: 4 }), text('lang', { minLength: 30 }), text('leer', { label: '', required: true }),
      number('klein', { max: 10.5, integer: true }), number('gross', { min: 5000.5, integer: true }),
      date('frueh', { max: '20200115' }), date('spaet', { min: '20300115' }),
      field('iban', 'iban', { countryWhitelist: ['DE', 'AT'] }), field('phone', 'tel', { region: 'DE' }),
      boxes('arten', { required: true }),
    ];
    const example = exampleAnswers(fields);
    expect(check(fields, example)).toEqual({ answers: example, invalidKeys: [] });
  });

  it('shows a date whose day and month cannot be mistaken for each other', () => {
    expect(exampleAnswers([date('beginn')])).toEqual({ beginn: '20270201' });
  });

  it('is the same every time', () => {
    const fields = VALUE_TYPES.map((type) => field(type, type));
    expect(exampleAnswers(fields)).toEqual(exampleAnswers(fields));
  });
});
