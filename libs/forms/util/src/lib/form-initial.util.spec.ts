import { describe, expect, it } from 'vitest';

import { Field } from '@okr/shared-models';
import { parsePrefillParams } from '@okr/shared-util-core';

import { initialAnswers, otherKeyOf, startValues } from './form-initial.util';

let n = 0;
const f = (type: Field['type'], key: string, extra: Record<string, unknown> = {}): Field =>
  ({ id: `id${++n}`, key, label: key, required: false, width: 'full', order: n, type, ...extra }) as Field;
const person = (key: string) => f('person', key);
const categoryWithOther = (key: string, extra: Record<string, unknown> = {}) =>
  f('category', key, { categoryName: 'art', allowOther: true, ...extra });

describe('initialAnswers', () => {
  it('keeps the picked record of a picker', () => {
    expect(initialAnswers([person('kunde')], { kunde: 'Anna', kundeKey: 'p1' })).toEqual({ kunde: 'Anna', kundeKey: 'p1' });
    expect(initialAnswers([f('org', 'firma')], { firma: 'ACME', firmaKey: 'o1' })).toEqual({ firma: 'ACME', firmaKey: 'o1' });
  });

  it('starts a picker without a picked record', () => {
    expect(initialAnswers([person('kunde')], {})).toEqual({ kunde: '', kundeKey: '' });
    expect(initialAnswers([person('kunde')], { kunde: 'Anna' })).toEqual({ kunde: 'Anna', kundeKey: '' });
  });

  it('drops a picked record without its name, and one that is no text', () => {
    expect(initialAnswers([person('kunde')], { kundeKey: 'p1' })).toEqual({ kunde: '', kundeKey: '' });
    expect(initialAnswers([person('kunde')], { kunde: ' ', kundeKey: 'p1' })).toMatchObject({ kundeKey: '' });
    expect(initialAnswers([person('kunde')], { kunde: 'Anna', kundeKey: 7 })).toMatchObject({ kundeKey: '' });
  });

  it('never writes over a real field that owns the key', () => {
    const fields = [f('text', 'kundeKey'), person('kunde'), f('text', 'artOther'), categoryWithOther('art')];
    expect(initialAnswers(fields, { kunde: 'Anna', kundeKey: 'typed', art: 'other', artOther: 'mine' }))
      .toEqual({ kundeKey: 'typed', kunde: 'Anna', artOther: 'mine', art: 'other' });
  });

  it('keeps the «Andere» text only while «Andere» is picked', () => {
    expect(initialAnswers([categoryWithOther('art')], { art: 'other', artOther: 'Miete' })).toEqual({ art: 'other', artOther: 'Miete' });
    expect(initialAnswers([categoryWithOther('art', { display: 'checkboxes' })], { art: ['a', 'other'], artOther: 'Miete' }))
      .toEqual({ art: ['a', 'other'], artOther: 'Miete' });
    expect(initialAnswers([categoryWithOther('art')], { art: 'a', artOther: 'Miete' })).toEqual({ art: 'a', artOther: '' });
    expect(initialAnswers([categoryWithOther('art')], {})).toEqual({ art: '', artOther: '' });
  });

  it('gives a category without «Andere» no text answer', () => {
    expect(initialAnswers([f('category', 'art', { categoryName: 'art' })], { art: 'other', artOther: 'x' })).toEqual({ art: 'other' });
  });

  it('falls back to the default of each type, skips display elements and ignores unknown keys', () => {
    const fields = [f('text', 'a'), f('checkbox', 'b'), f('number', 'c'), f('label', 'd'), f('divider', '')];
    expect(initialAnswers(fields, { d: 'x', z: 1 })).toEqual({ a: '', b: false, c: null });
    expect(initialAnswers(fields, { b: true, c: 0 })).toEqual({ a: '', b: true, c: 0 });
  });
});

describe('startValues', () => {
  it('lets a fixed answer win over the prefilled one, together with its «Andere» text', () => {
    const fields = [categoryWithOther('art'), f('text', 'note')];
    expect(startValues(fields, { art: 'other', artOther: 'Miete', note: 'n' }, {}, { art: 'a' })).toEqual({ art: 'a', note: 'n' });
  });

  it('keeps a real field named like an «Andere» text of a fixed answer', () => {
    const fields = [categoryWithOther('art'), f('text', 'artOther')];
    expect(startValues(fields, { artOther: 'mine' }, {}, { art: 'a' })).toEqual({ art: 'a', artOther: 'mine' });
  });

  it('takes an implicit field from the implicit values only', () => {
    const fields = [f('implicit', 'courseId', { valueType: 'text' }), f('text', 'note')];
    expect(startValues(fields, { courseId: 'link' }, {}, {})).toEqual({});
    expect(startValues(fields, { courseId: 'link', note: 'n' }, { courseId: 'page', note: 'x' }, {})).toEqual({ courseId: 'page', note: 'n' });
  });
});

// The public form's prefill is `parsePrefillParams(fields, <query params>)` — see form-section.ts
describe('answers from a link', () => {
  const fromLink = (fields: Field[], params: Record<string, string | string[]>) => {
    const { values, keys } = parsePrefillParams(fields, params);
    return { keys, answers: initialAnswers(fields, startValues(fields, values, {}, {})) };
  };

  it('never sets the picked record of a picker', () => {
    for (const type of ['person', 'org', 'resource'] as const) {
      const { keys, answers } = fromLink([f(type, 'kunde')], { kunde: 'Anna', kundeKey: 'p1' });
      expect(keys).toEqual([]);
      expect(answers).toEqual({ kunde: '', kundeKey: '' });
    }
  });

  it('never sets the «Andere» text, nor picks «Andere»', () => {
    for (const display of ['select', 'radio', 'checkboxes']) {
      const { keys, answers } = fromLink([categoryWithOther('art', { display })], { art: 'other', artOther: 'Miete' });
      expect(keys).toEqual([]);
      expect(answers['artOther']).toBe('');
    }
    expect(fromLink([categoryWithOther('art')], { art: 'a', artOther: 'Miete' }).answers).toEqual({ art: 'a', artOther: '' });
  });
});

describe('otherKeyOf', () => {
  it('appends Other', () => expect(otherKeyOf({ key: 'art' })).toBe('artOther'));
});
