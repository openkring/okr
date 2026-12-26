import { describe, expect, it, vi } from 'vitest';
import { LONG_NAME_LENGTH } from '@okr/shared-constants';
import { CategoryListModel, Field } from '@okr/shared-models';
import { defaultFromText, failedSettings, fieldConfigValidations, fieldLabelLength, isSettingShown } from './field-config.validations';

// Until the contact templates become category fields (Task 6) no template is one: inject a gender category template
vi.mock('./form-field-templates', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./form-field-templates')>();
  return {
    ...actual,
    templateFieldFor: (mappingKey: string | undefined, key: string) =>
      mappingKey === 'applications.default' && key === 'gender'
        ? { type: 'category', categoryName: 'gender' }
        : actual.templateFieldFor(mappingKey, key),
  };
});

const base = { id: 'f1', key: 'firstName', label: 'Vorname', required: false, width: 'full' as const, order: 0 };

describe('defaultFromText', () => {
  it('keeps the stored number while the text still means it', () => {
    expect(defaultFromText('number', '1.', 1)).toEqual({ action: 'keep' });
    expect(defaultFromText('number', '1.50', 1.5)).toEqual({ action: 'keep' });
  });

  it('stores the number as soon as the text coerces to another one', () => {
    expect(defaultFromText('number', '01', 0)).toEqual({ action: 'set', value: 1 });
    expect(defaultFromText('number', '1e3', undefined)).toEqual({ action: 'set', value: 1000 });
    expect(defaultFromText('number', '.5', undefined)).toEqual({ action: 'set', value: 0.5 });
    expect(defaultFromText('number', '1.05', 1)).toEqual({ action: 'set', value: 1.05 });
  });

  it('stores a text that is no number as typed, so the suite flags it', () => {
    expect(defaultFromText('number', '-', undefined)).toEqual({ action: 'set', value: '-' });
    expect(defaultFromText('number', 'abc', 3)).toEqual({ action: 'set', value: 'abc' });
  });

  it('removes the default on a blank text', () => {
    expect(defaultFromText('number', '   ', 3)).toEqual({ action: 'remove' });
    expect(defaultFromText('text', '', 'skiff-1')).toEqual({ action: 'remove' });
  });

  it('stores a text default as typed, and a boolean text as a boolean', () => {
    expect(defaultFromText('text', 'skiff-1', undefined)).toEqual({ action: 'set', value: 'skiff-1' });
    expect(defaultFromText('text', 'skiff-1', 'skiff-1')).toEqual({ action: 'keep' });
    expect(defaultFromText('boolean', 'true', undefined)).toEqual({ action: 'set', value: true });
  });
});

describe('fieldConfigValidations', () => {
  it('accepts a complete text field', () => {
    expect(fieldConfigValidations({ ...base, type: 'text' } as Field).isValid()).toBe(true);
  });

  describe('reserved keys', () => {
    const MSG = '@forms/feature.field.key_reserved';
    const field = { ...base, key: 'recipient', type: 'text' } as Field;

    it('refuses a reserved key', () => {
      expect(fieldConfigValidations(field, undefined, undefined, ['recipient']).getErrors('key')).toEqual([MSG]);
    });

    it('accepts it without the list, and any other key with it', () => {
      expect(fieldConfigValidations(field).hasErrors('key')).toBe(false);
      expect(fieldConfigValidations(field, undefined, undefined, []).hasErrors('key')).toBe(false);
      expect(fieldConfigValidations({ ...field, key: 'recipientName' } as Field, undefined, undefined, ['recipient']).hasErrors('key')).toBe(false);
    });

    it('compares case-sensitively', () => {
      expect(fieldConfigValidations({ ...field, key: 'zipCity' } as Field, undefined, undefined, ['zipcity']).hasErrors('key')).toBe(false);
    });

    it('leaves a display element alone: its key is never used', () => {
      expect(fieldConfigValidations({ ...field, type: 'label' } as Field, undefined, undefined, ['recipient']).isValid()).toBe(true);
    });
  });

  it('requires label and key on an input field', () => {
    const result = fieldConfigValidations({ ...base, type: 'text', label: '', key: '' } as Field);
    expect(result.getErrors('label')).toContain('required');
    expect(result.getErrors('key')).toContain('required');
  });

  it('accepts camelCase keys only', () => {
    for (const key of ['1st', 'first name', 'a-b', 'first_name', 'FirstName', '_x1']) {
      expect(fieldConfigValidations({ ...base, type: 'text', key } as Field).hasErrors('key')).toBe(true);
    }
    for (const key of ['firstName', 'email', 'address2']) {
      expect(fieldConfigValidations({ ...base, type: 'text', key } as Field).hasErrors('key')).toBe(false);
    }
  });

  it('needs no key on display elements and no label on a divider', () => {
    expect(fieldConfigValidations({ ...base, type: 'divider', label: '', key: '' } as Field).isValid()).toBe(true);
    expect(fieldConfigValidations({ ...base, type: 'label', label: 'Hinweis', key: '' } as Field).isValid()).toBe(true);
    expect(fieldConfigValidations({ ...base, type: 'label', label: '', key: '' } as Field).hasErrors('label')).toBe(true);
  });

  it('requires a category on a category field', () => {
    expect(fieldConfigValidations({ ...base, type: 'category', categoryName: '' } as Field).hasErrors('categoryName')).toBe(true);
    expect(fieldConfigValidations({ ...base, type: 'category', categoryName: 'gender' } as Field).isValid()).toBe(true);
  });

  it('requires the text of a paragraph but no key', () => {
    expect(fieldConfigValidations({ ...base, type: 'paragraph', label: 'Bitte beachten…', key: '' } as Field).isValid()).toBe(true);
    expect(fieldConfigValidations({ ...base, type: 'paragraph', label: '', key: '' } as Field).hasErrors('label')).toBe(true);
  });

  it('allows prose length for the text of a label or paragraph element only', () => {
    expect(fieldLabelLength({ type: 'label' })).toBeGreaterThan(fieldLabelLength({ type: 'text' }));
    expect(fieldLabelLength({ type: 'paragraph' })).toBe(fieldLabelLength({ type: 'label' }));
  });

  it('validates a «Nur anzeigen, wenn …» rule under visibleIf', () => {
    const ok = { ...base, type: 'text', visibleIf: { match: 'all', conditions: [{ fieldId: 'f0', op: 'equals', value: 'x' }] } } as Field;
    expect(fieldConfigValidations(ok).isValid()).toBe(true);

    const noValue = { ...base, type: 'text', visibleIf: { match: 'all', conditions: [{ fieldId: 'f0', op: 'equals' }] } } as Field;
    expect(fieldConfigValidations(noValue).hasErrors('visibleIf.conditions.0.value')).toBe(true);

    const noField = { ...base, type: 'divider', key: '', label: '', visibleIf: { match: 'any', conditions: [{ fieldId: '', op: 'isFilled' }] } } as Field;
    expect(fieldConfigValidations(noField).hasErrors('visibleIf.conditions.0.fieldId')).toBe(true);

    const empty = { ...base, type: 'text', visibleIf: { match: 'all', conditions: [] } } as unknown as Field;
    expect(fieldConfigValidations(empty).hasErrors('visibleIf.conditions')).toBe(true);
  });

  it('checks no rule when none is set', () => {
    const result = fieldConfigValidations({ ...base, type: 'text' } as Field);
    expect(Object.keys(result.getErrors()).some(k => k.startsWith('visibleIf'))).toBe(false);
  });

  describe('implicit field (spec §8.1)', () => {
    const implicit = (extra: Record<string, unknown> = {}) => ({ ...base, key: 'courseId', type: 'implicit', valueType: 'text', ...extra }) as Field;

    it('accepts a typed implicit field with and without a default value', () => {
      expect(fieldConfigValidations(implicit()).isValid()).toBe(true);
      expect(fieldConfigValidations(implicit({ defaultValue: 'skiff-1' })).isValid()).toBe(true);
      expect(fieldConfigValidations(implicit({ valueType: 'number', defaultValue: 3 })).isValid()).toBe(true);
      expect(fieldConfigValidations(implicit({ valueType: 'number', defaultValue: '3' })).isValid()).toBe(true);
      expect(fieldConfigValidations(implicit({ valueType: 'boolean', defaultValue: true })).isValid()).toBe(true);
    });

    it('requires the type of the value', () => {
      expect(fieldConfigValidations(implicit({ valueType: undefined })).hasErrors('valueType')).toBe(true);
      expect(fieldConfigValidations(implicit({ valueType: 'date' })).hasErrors('valueType')).toBe(true);
    });

    it('rejects a default value that does not coerce to the type', () => {
      expect(fieldConfigValidations(implicit({ valueType: 'number', defaultValue: 'abc' })).getErrors('defaultValue')).toContain('@forms/feature.field.default_invalid');
      expect(fieldConfigValidations(implicit({ valueType: 'boolean', defaultValue: 'maybe' })).hasErrors('defaultValue')).toBe(true);
    });

    it('treats an empty default value as none', () => {
      expect(fieldConfigValidations(implicit({ valueType: 'number', defaultValue: '' })).isValid()).toBe(true);
    });

    it('R1: rejects an implicit field that is an AHV field (key ssnId)', () => {
      const result = fieldConfigValidations(implicit({ key: 'ssnId', defaultValue: '7561234567897' }));
      expect(result.getErrors('key')).toContain('@forms/feature.fields.implicit_ssn');
      expect(fieldConfigValidations(implicit({ key: 'courseId' })).hasErrors('key')).toBe(false);
    });

    it('caps a text default at LONG_NAME_LENGTH, as the builder input does', () => {
      expect(fieldConfigValidations(implicit({ defaultValue: 'x'.repeat(LONG_NAME_LENGTH) })).isValid()).toBe(true);
      expect(fieldConfigValidations(implicit({ defaultValue: 'x'.repeat(LONG_NAME_LENGTH + 1) })).hasErrors('defaultValue')).toBe(true);
      expect(fieldConfigValidations(implicit({ valueType: 'number', defaultValue: 12345 })).isValid()).toBe(true);
    });

    it('ignores help text, placeholder and a rule it never shows', () => {
      const hidden = implicit({
        helpText: 'x'.repeat(LONG_NAME_LENGTH + 1), placeholder: 'x'.repeat(200),
        visibleIf: { match: 'all', conditions: [{ fieldId: '', op: '' }] },
      });
      expect(fieldConfigValidations(hidden).isValid()).toBe(true);
      // a visible field still gets all three checked
      const text = { ...base, type: 'text', helpText: 'x'.repeat(LONG_NAME_LENGTH + 1), visibleIf: { match: 'all', conditions: [{ fieldId: '', op: '' }] } } as unknown as Field;
      expect(fieldConfigValidations(text).hasErrors('helpText')).toBe(true);
      expect(fieldConfigValidations(text).isValid()).toBe(false);
    });

    it('checks no value type on other fields', () => {
      expect(fieldConfigValidations({ ...base, type: 'text' } as Field).hasErrors('valueType')).toBe(false);
    });
  });

  describe('allowOther (spec §9)', () => {
    const radio = (extra: Record<string, unknown> = {}) => ({ ...base, key: 'kurs', type: 'category', categoryName: 'kurs', display: 'radio', ...extra }) as Field;

    it('accepts it on a category field', () => {
      expect(fieldConfigValidations(radio({ allowOther: true })).isValid()).toBe(true);
      expect(fieldConfigValidations({ ...base, key: 'k', type: 'category', categoryName: 'k', allowOther: true } as Field).isValid()).toBe(true);
    });

    it('rejects it on a single checkbox', () => {
      expect(fieldConfigValidations({ ...base, key: 'k', type: 'checkbox', allowOther: true } as Field).getErrors('allowOther'))
        .toContain('@forms/feature.field.allow_other_blocked');
    });

    it('rejects it on a typed choice key of the mapping and on an AHV key', () => {
      const gender = radio({ key: 'gender', allowOther: true });
      expect(fieldConfigValidations(gender, 'applications.default').hasErrors('allowOther')).toBe(true);
      expect(fieldConfigValidations(gender).hasErrors('allowOther')).toBe(false);
      expect(fieldConfigValidations(radio({ key: 'ssnId', allowOther: true })).hasErrors('allowOther')).toBe(true);
    });

    it('rejects it on a category list that has an item named other (spec 1.204)', () => {
      const gender = { name: 'gender', items: [{ name: 'male' }, { name: 'other' }] } as unknown as CategoryListModel;
      const field = { ...base, key: 'k', type: 'category', categoryName: 'gender', allowOther: true } as Field;
      expect(fieldConfigValidations(field, undefined, [gender]).getErrors('allowOther')).toContain('@forms/feature.field.allow_other_list_blocked');
      expect(fieldConfigValidations(field).hasErrors('allowOther')).toBe(false);
    });

    it('does not check it when switched off', () => {
      expect(fieldConfigValidations(radio({ key: 'gender', allowOther: false }), 'applications.default').hasErrors('allowOther')).toBe(false);
    });
  });

  describe('typed list of a template choice key (spec 1.204 §4.5)', () => {
    const field = (categoryName: string) => ({ ...base, key: 'gender', type: 'category', categoryName }) as Field;

    it('rejects another list than the template one', () => {
      expect(fieldConfigValidations(field('contact_subject'), 'applications.default').getErrors('categoryName'))
        .toContain('@forms/feature.field.typed_list_mismatch');
    });

    it('accepts the template list', () => {
      expect(fieldConfigValidations(field('gender'), 'applications.default').hasErrors('categoryName')).toBe(false);
    });

    it('does not apply to another mapping or key', () => {
      expect(fieldConfigValidations(field('contact_subject'), 'does.not.exist').hasErrors('categoryName')).toBe(false);
      expect(fieldConfigValidations({ ...field('contact_subject'), key: 'prio' } as Field, 'applications.default').hasErrors('categoryName')).toBe(false);
    });
  });

  describe('course field (1.152)', () => {
    const course = { ...base, key: 'courseKey', type: 'course' as const, audienceFrom: 'applicationAs' };

    it('accepts a course field with an audienceFrom', () => {
      expect(fieldConfigValidations(course as Field, 'applications.default').isValid()).toBe(true);
    });

    it('requires audienceFrom', () => {
      expect(fieldConfigValidations({ ...course, audienceFrom: '' } as Field).hasErrors('audienceFrom')).toBe(true);
    });

    it('refuses «Andere …» on a course field', () => {
      expect(fieldConfigValidations({ ...course, allowOther: true } as unknown as Field).hasErrors('allowOther')).toBe(true);
    });
  });
});

describe('isSettingShown', () => {
  const none: ReadonlySet<string> = new Set();
  const SHOWN = ['label', 'key', 'helpText', 'required', 'width', 'visibleIf', 'categoryName'];
  const HIDDEN = [
    'placeholder', 'display', 'showPrice', 'allowOther', 'filter', 'allowCustom', 'autoGrow', 'isIndented', 'isSmall',
    'audienceFrom', 'valueType', 'defaultValue', 'fromLink', 'lockWhenPrefilled', 'asProperty',
  ];

  it('shows everything in the full editor', () => {
    for (const setting of [...SHOWN, ...HIDDEN]) expect(isSettingShown(setting, false, none)).toBe(true);
  });

  it('shows only the basic settings in the simple editor', () => {
    for (const setting of SHOWN) expect(isSettingShown(setting, true, none)).toBe(true);
    for (const setting of HIDDEN) expect(isSettingShown(setting, true, none)).toBe(false);
  });

  it('shows every hidden setting that blocks saving', () => {
    const blocked: [Record<string, unknown>, string][] = [
      [{ type: 'category', categoryName: 'gender', key: 'ssnId', allowOther: true }, 'allowOther'],
      [{ type: 'text', allowOther: true }, 'allowOther'],
      [{ type: 'text', placeholder: 7 }, 'placeholder'],
      [{ type: 'org', filter: 7 }, 'filter'],
      [{ type: 'course' }, 'audienceFrom'],
      [{ type: 'implicit' }, 'valueType'],
      [{ type: 'implicit', valueType: 'number', defaultValue: 'abc' }, 'defaultValue'],
    ];
    for (const [extra, setting] of blocked) {
      const failed = failedSettings(fieldConfigValidations({ ...base, ...extra } as unknown as Field).getErrors(), none);
      expect([...failed]).toContain(setting);
      expect(isSettingShown(setting, true, failed)).toBe(true);
    }
  });

  it('keeps a setting in view once its error is fixed', () => {
    const failed = failedSettings({ placeholder: ['tooLong'] }, none);
    expect(isSettingShown('placeholder', true, failedSettings({}, failed))).toBe(true);
  });
});
