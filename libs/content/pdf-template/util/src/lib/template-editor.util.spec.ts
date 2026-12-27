import Handlebars from 'handlebars';
import { describe, expect, it } from 'vitest';
import type { Field, FieldType } from '@okr/shared-models';
import { checkAnswers } from './template-answers.util';
import {
  alertText, canCreateField, groupFindings, newTemplateField, placeholderOptions, previewPayload, publishWarnings, renameInTexts, withFieldOrder,
} from './template-editor.util';
import { checkTemplateFields, standardPlaceholders, TEMPLATE_FIELD_TYPES } from './template-fields.util';

const parse = Handlebars.parse;
const field = (key: string, type: FieldType, extra: object = {}) =>
  ({ id: key, key, type, label: `L ${key}`, required: false, width: 'full', order: 0, ...extra }) as Field;

describe('newTemplateField', () => {
  it('creates the text field of a finding', () => {
    expect(newTemplateField('text', [field('a', 'date')], { key: 'honorar', label: 'honorar' }))
      .toEqual({ id: expect.stringMatching(/.+/), key: 'honorar', label: 'honorar', type: 'text', required: false, width: 'full', order: 1 });
  });

  it('takes a key that is still free', () => {
    const fields = [field('field1', 'text'), field('field3', 'label')];
    expect(newTemplateField('text', fields, { label: 'Text' }).key).toBe('field2');
    expect(newTemplateField('text', [...fields, field('field2', 'text')], { label: 'Text' }).key).toBe('field4');
  });

  it.each(TEMPLATE_FIELD_TYPES)('sets no property of a %s field to undefined', (type) => {
    const created = newTemplateField(type, [], { label: 'X' });
    expect(created.type).toBe(type);
    expect(Object.values(created)).not.toContain(undefined);
  });

  it('starts a picker without a filter, since the setting is not shown here', () => {
    expect(newTemplateField('org', [], { label: 'X' })).toMatchObject({ filter: '', allowCustom: true });
  });
});

describe('withFieldOrder', () => {
  it('numbers the fields in the order of the list and keeps the input', () => {
    const fields = [field('b', 'text', { order: 1 }), field('a', 'text', { order: 0 })];
    expect(withFieldOrder(fields).map((f) => [f.key, f.order])).toEqual([['b', 0], ['a', 1]]);
    expect(fields[0].order).toBe(1);
  });
});

describe('canCreateField', () => {
  it.each([
    ['honorar', true], ['honorar2', true],
    ['recipient.nme', false], ['../honorar', false], ['Honorar', false], ['@root.x', false], ['mein-feld', false],
    ['contract', false], ['formatDate', false], ['toString', false], ['titel', false],
  ])('%s: %s', (name, expected) => {
    expect(canCreateField(name, [field('titel', 'label')])).toBe(expected);
  });
});

describe('groupFindings', () => {
  const fields = [field('honorar', 'number'), field('kunde', 'person')];

  it('puts the lines of the same finding together, blocking ones first', () => {
    const rows = groupFindings([
      { kind: 'unused', name: 'honorar' }, { kind: 'noSignatures' },
      { kind: 'unknown', name: 'foo', line: 2 }, { kind: 'raw', name: 'foo', line: 2 }, { kind: 'unknown', name: 'foo', line: 5 }, { kind: 'unknown', name: 'foo' },
    ], fields);
    expect(rows).toEqual([
      { kind: 'unknown', name: 'foo', detail: '', lines: [2, 5], isBlocking: true, canCreate: true },
      { kind: 'raw', name: 'foo', detail: '', lines: [2], isBlocking: true, canCreate: false },
      { kind: 'unused', name: 'L honorar', detail: '', lines: [], isBlocking: false, canCreate: false },
      { kind: 'noSignatures', name: '', detail: '', lines: [], isBlocking: false, canCreate: false },
    ]);
  });

  it('keeps the technical message as detail', () => {
    expect(groupFindings([{ kind: 'compile', message: 'Parse error', line: 3 }, { kind: 'compile', message: 'Other' }], fields)).toEqual([
      { kind: 'compile', name: '', detail: 'Parse error', lines: [3], isBlocking: true, canCreate: false },
      { kind: 'compile', name: '', detail: 'Other', lines: [], isBlocking: true, canCreate: false },
    ]);
  });
});

describe('publishWarnings', () => {
  const texts = { unused: 'Nicht im Text: {names}.', noSignatures: 'Keine Unterschriften.' };
  const fields = [field('a', 'text'), field('b', 'text')];

  it('puts all warnings into one message', () => {
    expect(publishWarnings([{ kind: 'unused', name: 'a' }, { kind: 'unused', name: 'b' }, { kind: 'noSignatures' }], fields, texts))
      .toBe('Nicht im Text: L a, L b. Keine Unterschriften.');
    expect(publishWarnings([{ kind: 'noSignatures' }], fields, texts)).toBe('Keine Unterschriften.');
  });

  it('is empty without warnings', () => {
    expect(publishWarnings([], fields, texts)).toBe('');
  });

  it('escapes the labels: an alert renders its text as HTML', () => {
    const marked = [field('a', 'text', { label: '<img src=x onerror=alert(1)> & Co' })];
    expect(publishWarnings([{ kind: 'unused', name: 'a' }], marked, texts))
      .toBe('Nicht im Text: &lt;img src=x onerror=alert(1)&gt; &amp; Co.');
    expect(publishWarnings([{ kind: 'unused', name: '<b>x</b>' }], [], texts)).toBe('Nicht im Text: &lt;b&gt;x&lt;/b&gt;.');
  });
});

describe('alertText', () => {
  it('escapes what is filled in, not the text itself', () => {
    expect(alertText('Heisst «{to}» statt «{from}».<br>', { from: '<b>a</b>', to: 'b"' }))
      .toBe('Heisst «b&quot;» statt «&lt;b&gt;a&lt;/b&gt;».<br>');
  });
});

describe('placeholderOptions', () => {
  const fields = [field('honorar', 'number'), field('mitSpesen', 'checkbox'), field('titel', 'label'), field('beginn', 'date')];

  it('lists the fields, then the standard values', () => {
    const options = placeholderOptions(fields);
    expect(options.slice(0, 4)).toEqual([
      { label: 'L honorar', text: '{{honorar}}' }, { label: 'L honorar', text: '{{formatAmount honorar}}' },
      { label: 'L mitSpesen', text: '{{#if mitSpesen}}{{/if}}' }, { label: 'L beginn', text: '{{beginn}}' },
    ]);
    expect(options.slice(4).map((o) => o.text)).toEqual(standardPlaceholders().map((name) =>
      name === 'recipient.isOrg' ? '{{#if recipient.isOrg}}{{/if}}' : `{{${name}}}`));
  });

  it('keeps the line breaks of a long text', () => {
    const long = { ...field('leistungen', 'text'), multiline: true };
    expect(placeholderOptions([long, field('ort', 'text')]).slice(0, 2).map((o) => o.text)).toEqual(['{{formatLines leistungen}}', '{{ort}}']);
    expect(checkTemplateFields({ html: '{{formatLines leistungen}}', fields: [long] }, parse)).toEqual([{ kind: 'noSignatures' }]);
  });

  it('offers only what the check accepts', () => {
    const html = placeholderOptions(fields).map((o) => o.text).join('');
    expect(checkTemplateFields({ html, fields }, parse)).toEqual([{ kind: 'noSignatures' }]);
  });
});

describe('renameInTexts', () => {
  it('renames in the html and in the partials', () => {
    expect(renameInTexts({ html: '{{a}}', partials: { x: '{{a}}', y: 'a' } }, 'a', 'b', parse)).toEqual({ html: '{{b}}', partials: { x: '{{b}}', y: 'a' } });
  });

  it('gives nothing when no placeholder has the name', () => {
    expect(renameInTexts({ html: 'a {{c}}', partials: {} }, 'a', 'b', parse)).toBeUndefined();
    expect(renameInTexts({ html: 'a' }, 'a', 'b', parse)).toBeUndefined();
  });
});

describe('previewPayload', () => {
  const fields = [
    field('honorar', 'number'), field('beginn', 'date'), field('land', 'country'), field('art', 'category', { categoryName: 'x', display: 'select' }),
  ];

  it('fills fields and standard values with printed examples', () => {
    const payload = previewPayload(fields, '{}', 'de');
    expect(payload).toMatchObject({ honorar: 1000, beginn: '01.02.2027', land: 'Schweiz', art: 'L art' });
    expect(checkAnswers(fields, { honorar: 1000 }, '20261226').invalidKeys).toEqual([]);
  });

  it('has a value for every standard placeholder and shows the signatures', () => {
    const payload = previewPayload(fields, '{}', 'de') as Record<string, Record<string, unknown>>;
    for (const name of standardPlaceholders()) {
      const [object, part] = name.split('.');
      expect(payload[object][part], name).toBeDefined();
    }
    expect(payload['signatures']).toMatchObject([{ side: 'ours', pattern: '' }, { side: 'theirs', pattern: '' }]);
  });

  it('shows dates in which a swap of day and month would be seen', () => {
    const { contract, document } = previewPayload(fields, '{}', 'de') as Record<string, Record<string, string>>;
    const dates = [document['date'], contract['startDate'], contract['endDate']].map((d) => d.split('.').map(Number));
    for (const [day, month] of dates) {
      expect(Math.max(day, month)).toBeLessThanOrEqual(12);
      expect(day).not.toBe(month);
    }
    const [, start, end] = dates.map(([day, month, year]) => new Date(year, month - 1, day).getTime());
    expect(end).toBeGreaterThan(start);
  });

  it('lets the sample data win, value by value', () => {
    const payload = previewPayload(fields, '{"honorar": 5, "recipient": {"name": "Rita"}, "signatures": [], "extra": 1}', 'de');
    expect(payload).toMatchObject({ honorar: 5, recipient: { name: 'Rita', country: 'Schweiz' }, extra: 1 });
    expect(payload['signatures']).toEqual([]);
  });

  it('keeps the examples when the sample data cannot be read', () => {
    expect(previewPayload(fields, '{oops', 'de')).toMatchObject({ honorar: 1000 });
    expect(previewPayload(fields, 'null', 'de')).toMatchObject({ honorar: 1000 });
  });

  it('is only the sample data for a template without fields', () => {
    expect(previewPayload([], '{"a": {"b": 1}}', 'de')).toEqual({ a: { b: 1 } });
    expect(previewPayload(undefined, '', 'de')).toEqual({});
    expect(previewPayload(undefined, '{oops', 'de')).toEqual({});
  });
});
