import { describe, expect, it } from 'vitest';

import { CategoryField, CategoryListModel, ConditionOp, DerivedValue, Field, FieldType, FormMapping, VisibilityRule } from '@okr/shared-models';

import {
  categoryChoices, conditionalBlockMembers, conditionChoices, conditionOpsFor, conditionValueKind, controllingFieldCandidates, describeRule,
  derivedKeysSetByMapping, derivedValuesReferencing, errorsUnder, fieldsReferencing, findDerivedRuleIssues, findRuleIssues, hasVisibilityRules,
  previewDerivedValues, removeDerivedReferencesTo, removeReferencesTo,
} from './form-rules.util';

function f(id: string, type: FieldType, order: number, extra: Record<string, unknown> = {}): Field {
  return { id, key: type === 'divider' ? '' : `key${id}`, label: `Label ${id}`, required: false, width: 'full', order, type, ...extra } as Field;
}

const OPS: Record<ConditionOp, string> = {
  equals: 'ist', notEquals: 'ist nicht', in: 'ist eine von', notIn: 'ist keine von',
  isChecked: 'ist angekreuzt', isNotChecked: 'ist nicht angekreuzt', contains: 'enthält', notContains: 'enthält nicht',
  lt: 'ist kleiner als', lte: 'ist höchstens', gt: 'ist grösser als', gte: 'ist mindestens', between: 'liegt zwischen',
  ageGte: 'Alter mindestens', ageLt: 'Alter unter', isFilled: 'ist ausgefüllt', isEmpty: 'ist leer',
};

describe('conditionOpsFor (spec §5)', () => {
  it('offers choice operators for dropdown, radio and category', () => {
    for (const t of ['dropdown', 'radio', 'category'] as const) {
      expect(conditionOpsFor(f('a', t, 0, { options: [] }))).toEqual(['equals', 'notEquals', 'in', 'notIn']);
    }
  });

  it('distinguishes a single checkbox from a checkbox with options', () => {
    expect(conditionOpsFor(f('a', 'checkbox', 0))).toEqual(['isChecked', 'isNotChecked']);
    expect(conditionOpsFor(f('a', 'checkbox', 0, { options: [] }))).toEqual(['isChecked', 'isNotChecked']);
    expect(conditionOpsFor(f('a', 'checkbox', 0, { options: [{ label: 'A', value: 'a' }] }))).toEqual(['contains', 'notContains', 'isEmpty', 'isFilled']);
  });

  it('offers comparisons for number and rating', () => {
    for (const t of ['number', 'rating'] as const) {
      expect(conditionOpsFor(f('a', t, 0))).toEqual(['equals', 'lt', 'lte', 'gt', 'gte', 'between']);
    }
  });

  it('offers date comparisons and the age operators for date', () => {
    expect(conditionOpsFor(f('a', 'date', 0))).toEqual(['lt', 'gt', 'between', 'ageGte', 'ageLt']);
  });

  it('offers text operators for text, email and phone', () => {
    for (const t of ['text', 'email', 'phone'] as const) {
      expect(conditionOpsFor(f('a', t, 0))).toEqual(['equals', 'notEquals', 'isFilled', 'isEmpty']);
    }
  });

  it('offers only filled/empty for value-less inputs', () => {
    for (const t of ['file', 'images', 'signature', 'avatar', 'time', 'iban', 'ssn', 'password'] as const) {
      expect(conditionOpsFor(f('a', t, 0))).toEqual(['isFilled', 'isEmpty']);
    }
  });

  it('offers only filled/empty for a legacy text field keyed ssnId', () => {
    expect(conditionOpsFor({ ...f('a', 'text', 0), key: 'ssnId' })).toEqual(['isFilled', 'isEmpty']);
  });

  it('offers nothing for display elements', () => {
    for (const t of ['label', 'paragraph', 'divider'] as const) {
      expect(conditionOpsFor(f('a', t, 0))).toEqual([]);
    }
  });
});

describe('controllingFieldCandidates', () => {
  it('returns input fields with a lower order, sorted by order', () => {
    const fields = [f('c', 'text', 2), f('a', 'text', 0), f('b', 'date', 1), f('d', 'text', 3)];
    expect(controllingFieldCandidates(fields, fields[0]).map(x => x.id)).toEqual(['a', 'b']);
  });

  it('excludes display fields, the target itself and later fields', () => {
    const fields = [f('a', 'text', 0), f('lbl', 'label', 1), f('div', 'divider', 2), f('t', 'text', 3), f('z', 'text', 4)];
    expect(controllingFieldCandidates(fields, fields[3]).map(x => x.id)).toEqual(['a']);
  });

  it('gives a divider the same candidates', () => {
    const fields = [f('a', 'text', 0), f('div', 'divider', 1)];
    expect(controllingFieldCandidates(fields, fields[1]).map(x => x.id)).toEqual(['a']);
  });
});

describe('describeRule', () => {
  const fields = [
    f('dob', 'date', 0, { label: 'Geburtsdatum' }),
    f('exp', 'checkbox', 1, { label: 'Ich bin schon gerudert' }),
    f('lvl', 'dropdown', 2, { label: 'Stufe', options: [{ label: 'Anfänger', value: 'beg' }, { label: 'Profi', value: 'pro' }] }),
    f('num', 'number', 3, { label: 'Anzahl' }),
  ];

  it('joins conditions of an all-rule with «und»', () => {
    const rule: VisibilityRule = { match: 'all', conditions: [{ fieldId: 'dob', op: 'ageLt', value: 20 }, { fieldId: 'exp', op: 'isChecked' }] };
    expect(describeRule(rule, fields, OPS)).toBe('wenn Geburtsdatum Alter unter 20 und Ich bin schon gerudert ist angekreuzt');
  });

  it('joins conditions of an any-rule with «oder»', () => {
    const rule: VisibilityRule = { match: 'any', conditions: [{ fieldId: 'dob', op: 'ageGte', value: 20 }, { fieldId: 'exp', op: 'isFilled' }] };
    expect(describeRule(rule, fields, OPS)).toBe('wenn Geburtsdatum Alter mindestens 20 oder Ich bin schon gerudert ist ausgefüllt');
  });

  it('shows option labels instead of stored values, and lists for in/between', () => {
    const rule: VisibilityRule = { match: 'all', conditions: [{ fieldId: 'lvl', op: 'in', value: ['beg', 'pro'] }, { fieldId: 'num', op: 'between', value: ['3', '7'] }] };
    expect(describeRule(rule, fields, OPS)).toBe('wenn Stufe ist eine von Anfänger, Profi und Anzahl liegt zwischen 3–7');
  });

  it('marks a condition on an unknown field and survives an empty rule', () => {
    const rule: VisibilityRule = { match: 'all', conditions: [{ fieldId: 'gone', op: 'isFilled' }] };
    expect(describeRule(rule, fields, OPS)).toBe('wenn ? ist ausgefüllt');
    expect(describeRule({ match: 'all', conditions: [] }, fields, OPS)).toBe('');
  });

  it('takes the connector words as an optional parameter', () => {
    const rule: VisibilityRule = { match: 'any', conditions: [{ fieldId: 'dob', op: 'ageLt', value: 20 }, { fieldId: 'exp', op: 'isChecked' }] };
    expect(describeRule(rule, fields, OPS, { if: 'if', and: 'and', or: 'or' })).toBe('if Geburtsdatum Alter unter 20 or Ich bin schon gerudert ist angekreuzt');
  });
});

describe('findRuleIssues', () => {
  const rule = (fieldId: string, op: ConditionOp = 'isFilled', value?: VisibilityRule['conditions'][number]['value']): { visibleIf: VisibilityRule } => ({
    visibleIf: { match: 'all', conditions: [{ fieldId, op, ...(value !== undefined ? { value } : {}) }] },
  });

  it('reports nothing for a sound form', () => {
    const fields = [f('a', 'text', 0), f('b', 'text', 1, rule('a'))];
    expect(findRuleIssues(fields)).toEqual([]);
  });

  it('knows «Andere»: no staleValue for `other` with allowOther, a staleValue once allowOther is off', () => {
    const options = [{ label: 'Etwas', value: 'etwas' }, { label: 'Viel', value: 'viel' }];
    const withOther = [
      f('a', 'dropdown', 0, { options, allowOther: true }),
      f('b', 'text', 1, rule('a', 'in', ['etwas', 'viel', 'other'])),
    ];
    expect(findRuleIssues(withOther)).toEqual([]);
    const without = [f('a', 'dropdown', 0, { options }), f('b', 'text', 1, rule('a', 'in', ['etwas', 'viel', 'other']))];
    expect(findRuleIssues(without)).toEqual([{ fieldId: 'b', reason: 'staleValue' }]);
    const switchedOff = [f('a', 'dropdown', 0, { options, allowOther: false }), f('b', 'text', 1, rule('a', 'equals', 'other'))];
    expect(findRuleIssues(switchedOff)).toEqual([{ fieldId: 'b', reason: 'staleValue' }]);
  });

  it('reports a missing controller, and a display-only controller', () => {
    const fields = [f('lbl', 'label', 0), f('a', 'text', 1, rule('gone')), f('b', 'text', 2, rule('lbl'))];
    expect(findRuleIssues(fields)).toEqual([
      { fieldId: 'a', reason: 'missing' },
      { fieldId: 'b', reason: 'missing' },
    ]);
  });

  it('reports a controller that is not earlier', () => {
    const fields = [f('b', 'text', 0, rule('a')), f('a', 'text', 1), f('c', 'text', 2, rule('c'))];
    expect(findRuleIssues(fields)).toEqual([
      { fieldId: 'b', reason: 'later' },
      { fieldId: 'c', reason: 'later' },
    ]);
  });

  it('reports a value that is no longer among the options', () => {
    const opts = [{ label: 'Ja', value: 'yes' }, { label: 'Nein', value: 'no' }];
    const fields = [
      f('d', 'dropdown', 0, { options: opts }),
      f('x', 'text', 1, rule('d', 'equals', 'maybe')),
      f('y', 'text', 2, rule('d', 'in', ['yes', 'gone'])),
      f('ok', 'text', 3, rule('d', 'notIn', ['yes', 'no'])),
    ];
    expect(findRuleIssues(fields)).toEqual([
      { fieldId: 'x', reason: 'staleValue' },
      { fieldId: 'y', reason: 'staleValue' },
    ]);
  });

  it('checks contains against checkbox options but ignores free-text controllers', () => {
    const fields = [
      f('c', 'checkbox', 0, { options: [{ label: 'A', value: 'a' }] }),
      f('t', 'text', 1),
      f('x', 'text', 2, rule('c', 'contains', ['b'])),
      f('y', 'text', 3, rule('t', 'equals', 'anything')),
    ];
    expect(findRuleIssues(fields)).toEqual([{ fieldId: 'x', reason: 'staleValue' }]);
  });

  it('covers the rules of dividers too', () => {
    const fields = [f('a', 'text', 0), f('div', 'divider', 1, rule('gone'))];
    expect(findRuleIssues(fields)).toEqual([{ fieldId: 'div', reason: 'missing' }]);
  });

  it('reports a dependent once per reason', () => {
    const fields = [
      f('a', 'text', 0),
      f('b', 'text', 1, { visibleIf: { match: 'all', conditions: [{ fieldId: 'gone', op: 'isFilled' }, { fieldId: 'gone2', op: 'isEmpty' }] } }),
    ];
    expect(findRuleIssues(fields)).toEqual([{ fieldId: 'b', reason: 'missing' }]);
  });
});

describe('removeReferencesTo', () => {
  it('drops conditions on the removed field and keeps the others', () => {
    const rule: VisibilityRule = { match: 'all', conditions: [{ fieldId: 'a', op: 'isFilled' }, { fieldId: 'b', op: 'isEmpty' }] };
    const fields = [f('a', 'text', 0), f('b', 'text', 1), f('c', 'text', 2, { visibleIf: rule })];
    const out = removeReferencesTo(fields, 'a');
    expect(out[2].visibleIf).toEqual({ match: 'all', conditions: [{ fieldId: 'b', op: 'isEmpty' }] });
  });

  it('removes the rule when no condition is left, without leaving the key behind', () => {
    const fields = [f('a', 'text', 0), f('c', 'text', 1, { visibleIf: { match: 'any', conditions: [{ fieldId: 'a', op: 'isFilled' }] } })];
    const out = removeReferencesTo(fields, 'a');
    expect('visibleIf' in out[1]).toBe(false);
  });

  it('does not mutate its input', () => {
    const rule: VisibilityRule = { match: 'all', conditions: [{ fieldId: 'a', op: 'isFilled' }] };
    const fields = [f('a', 'text', 0), f('c', 'text', 1, { visibleIf: rule })];
    const snapshot = structuredClone(fields);
    const out = removeReferencesTo(fields, 'a');
    expect(fields).toEqual(snapshot);
    expect(out).not.toBe(fields);
    expect(out[1]).not.toBe(fields[1]);
  });

  it('leaves unrelated fields untouched', () => {
    const fields = [f('a', 'text', 0), f('b', 'text', 1)];
    expect(removeReferencesTo(fields, 'zzz')).toEqual(fields);
  });

  it('cleans divider rules as well', () => {
    const fields = [f('a', 'text', 0), f('d', 'divider', 1, { visibleIf: { match: 'all', conditions: [{ fieldId: 'a', op: 'isFilled' }] } })];
    expect('visibleIf' in removeReferencesTo(fields, 'a')[1]).toBe(false);
  });
});

describe('fieldsReferencing', () => {
  it('lists the fields whose rule points at the given field, in form order', () => {
    const rule = (id: string): VisibilityRule => ({ match: 'all', conditions: [{ fieldId: id, op: 'isFilled' }] });
    const fields = [f('c', 'text', 2, { visibleIf: rule('a') }), f('a', 'text', 0), f('b', 'text', 1, { visibleIf: rule('a') }), f('d', 'text', 3, { visibleIf: rule('b') })];
    expect(fieldsReferencing(fields, 'a').map(x => x.id)).toEqual(['b', 'c']);
    expect(fieldsReferencing(fields, 'd')).toEqual([]);
  });
});

describe('conditionalBlockMembers', () => {
  it('collects the fields after a divider with a rule, up to the next divider', () => {
    const rule: VisibilityRule = { match: 'all', conditions: [{ fieldId: 'a', op: 'isFilled' }] };
    const fields = [
      f('a', 'text', 0), f('d1', 'divider', 1, { visibleIf: rule }), f('b', 'text', 2), f('c', 'paragraph', 3),
      f('d2', 'divider', 4), f('e', 'text', 5),
    ];
    expect([...conditionalBlockMembers(fields)]).toEqual(['b', 'c']);
  });

  it('ignores a divider whose rule has no condition', () => {
    const fields = [f('d1', 'divider', 0, { visibleIf: { match: 'all', conditions: [] } }), f('b', 'text', 1)];
    expect(conditionalBlockMembers(fields).size).toBe(0);
  });
});

describe('implicit fields as controllers (spec §8.1)', () => {
  it('offers the operators of checkbox / number / text by valueType', () => {
    expect(conditionOpsFor(f('a', 'implicit', 0, { valueType: 'boolean' }))).toEqual(['isChecked', 'isNotChecked']);
    expect(conditionOpsFor(f('a', 'implicit', 0, { valueType: 'number' }))).toEqual(conditionOpsFor(f('b', 'number', 0)));
    expect(conditionOpsFor(f('a', 'implicit', 0, { valueType: 'text' }))).toEqual(conditionOpsFor(f('b', 'text', 0)));
  });

  it('shows the value input of its valueType', () => {
    expect(conditionValueKind(f('a', 'implicit', 0, { valueType: 'boolean' }), 'isChecked')).toBe('none');
    expect(conditionValueKind(f('a', 'implicit', 0, { valueType: 'number' }), 'gte')).toBe('number');
    expect(conditionValueKind(f('a', 'implicit', 0, { valueType: 'number' }), 'between')).toBe('numberRange');
    expect(conditionValueKind(f('a', 'implicit', 0, { valueType: 'text' }), 'equals')).toBe('text');
  });
});

describe('conditionValueKind', () => {
  const opts = { options: [{ label: 'A', value: 'a' }] };
  it('needs no value for checked, filled and empty, or without a controller', () => {
    expect(conditionValueKind(f('a', 'checkbox', 0), 'isChecked')).toBe('none');
    expect(conditionValueKind(f('a', 'text', 0), 'isFilled')).toBe('none');
    expect(conditionValueKind(undefined, 'equals')).toBe('none');
    expect(conditionValueKind(f('a', 'text', 0), '')).toBe('none');
  });
  it('offers one or several options for choice fields', () => {
    expect(conditionValueKind(f('a', 'radio', 0, opts), 'equals')).toBe('option');
    expect(conditionValueKind(f('a', 'dropdown', 0, opts), 'in')).toBe('options');
    expect(conditionValueKind(f('a', 'category', 0, { categoryName: 'x' }), 'notIn')).toBe('options');
    expect(conditionValueKind(f('a', 'checkbox', 0, opts), 'contains')).toBe('option');
  });
  it('offers numbers, dates, ranges and years', () => {
    expect(conditionValueKind(f('a', 'number', 0), 'gte')).toBe('number');
    expect(conditionValueKind(f('a', 'rating', 0), 'between')).toBe('numberRange');
    expect(conditionValueKind(f('a', 'date', 0), 'lt')).toBe('date');
    expect(conditionValueKind(f('a', 'date', 0), 'between')).toBe('dateRange');
    expect(conditionValueKind(f('a', 'date', 0), 'ageLt')).toBe('age');
    expect(conditionValueKind(f('a', 'email', 0), 'equals')).toBe('text');
  });
});

describe('conditionChoices', () => {
  it('returns the options of a choice field', () => {
    expect(conditionChoices(f('a', 'radio', 0, { options: [{ label: 'Ja', value: 'yes' }] }))).toEqual([{ label: 'Ja', value: 'yes' }]);
    expect(conditionChoices(f('a', 'text', 0))).toEqual([]);
    expect(conditionChoices(undefined)).toEqual([]);
  });
  it('adds the reserved «Andere» choice when the field allows it (spec §9)', () => {
    const options = [{ label: 'Etwas', value: 'etwas' }];
    expect(conditionChoices(f('a', 'dropdown', 0, { options, allowOther: true }), [], 'Andere')).toEqual([
      ...options, { label: 'Andere', value: 'other' },
    ]);
    expect(conditionChoices(f('a', 'checkbox', 0, { options, allowOther: true }))).toHaveLength(2);
    expect(conditionChoices(f('a', 'radio', 0, { options }))).toEqual(options);
    expect(conditionChoices(f('a', 'dropdown', 0, { options: [], allowOther: true }))).toEqual([]);
  });
  it('returns the items of the category list of a category field', () => {
    const list = { name: 'mcat', items: [{ name: 'active' }, { name: 'junior' }] } as unknown as CategoryListModel;
    expect(conditionChoices(f('a', 'category', 0, { categoryName: 'mcat' }), [list]).map(o => o.value)).toEqual(['active', 'junior']);
    expect(conditionChoices(f('a', 'category', 0, { categoryName: 'other' }), [list])).toEqual([]);
  });
});

describe('errorsUnder', () => {
  it('keeps the errors under the prefix, keyed relative to it', () => {
    const errors = { label: ['required'], 'visibleIf.conditions': ['required'], 'visibleIf.conditions.0.op': ['required'] };
    expect(errorsUnder(errors, 'visibleIf.')).toEqual({ conditions: ['required'], 'conditions.0.op': ['required'] });
  });
});

describe('derivedKeysSetByMapping', () => {
  const mapping: FormMapping = {
    mappingKey: 'applications.junior', label: 'Junioren', modelType: 'ApplicationModel', collectionName: 'applications',
    defaults: { state: 'applied', applicationAs: 'youth' },
  };
  const derived = (key: string): DerivedValue => ({ key, cases: [] });

  it('returns the derived keys that are also mapping defaults', () => {
    expect([...derivedKeysSetByMapping([derived('applicationAs'), derived('ageGroup')], mapping)]).toEqual(['applicationAs']);
  });

  it('is empty without a mapping, without defaults or without derived values', () => {
    expect(derivedKeysSetByMapping([derived('applicationAs')], undefined).size).toBe(0);
    expect(derivedKeysSetByMapping([derived('applicationAs')], { ...mapping, defaults: undefined }).size).toBe(0);
    expect(derivedKeysSetByMapping(undefined, mapping).size).toBe(0);
  });

  it('ignores blank keys', () => {
    expect(derivedKeysSetByMapping([derived('')], { ...mapping, defaults: { '': 'x' } }).size).toBe(0);
  });
});

describe('previewDerivedValues (spec §6 SCS rule)', () => {
  const fields: Field[] = [
    f('dob', 'date', 0, { key: 'dateOfBirth' }),
    f('exp', 'checkbox', 1, { key: 'rowingExperience' }),
  ];
  const applicationAs: DerivedValue = {
    key: 'applicationAs',
    cases: [
      { when: { match: 'all', conditions: [{ fieldId: 'dob', op: 'ageLt', value: 20 }] }, value: 'youth' },
      { when: { match: 'all', conditions: [{ fieldId: 'exp', op: 'isChecked' }] }, value: 'transfer' },
    ],
    otherwise: 'adult',
  };
  const today = '20261102';
  const preview = (values: Record<string, unknown>) => previewDerivedValues({ fields, derivedValues: [applicationAs] }, values, today);

  it('born 2010 -> youth', () => {
    expect(preview({ dateOfBirth: '20100315', rowingExperience: true })).toEqual(['applicationAs = youth']);
  });

  it('born 1990 with rowing experience -> transfer', () => {
    expect(preview({ dateOfBirth: '19900101', rowingExperience: true })).toEqual(['applicationAs = transfer']);
  });

  it('born 1990 without rowing experience -> adult', () => {
    expect(preview({ dateOfBirth: '19900101', rowingExperience: false })).toEqual(['applicationAs = adult']);
  });

  it('leaves out a derived value with no matching case and no otherwise', () => {
    const noOtherwise = { ...applicationAs, otherwise: undefined };
    expect(previewDerivedValues({ fields, derivedValues: [noOtherwise] }, { dateOfBirth: '19900101' }, today)).toEqual([]);
  });

  it('copes with a legacy definition without derived values', () => {
    expect(previewDerivedValues({ fields } as { fields: Field[]; derivedValues: DerivedValue[] }, {}, today)).toEqual([]);
  });

  it('treats a hidden controlling answer as absent', () => {
    const hiddenExp = [fields[0], f('exp', 'checkbox', 1, {
      key: 'rowingExperience', visibleIf: { match: 'all', conditions: [{ fieldId: 'dob', op: 'ageGte', value: 60 }] },
    })];
    expect(previewDerivedValues({ fields: hiddenExp, derivedValues: [applicationAs] }, { dateOfBirth: '19900101', rowingExperience: true }, today))
      .toEqual(['applicationAs = adult']);
  });
});

describe('derived values referencing a deleted or retyped field', () => {
  const cond = (fieldId: string, op: ConditionOp, value?: unknown) => ({ fieldId, op, ...(value !== undefined ? { value } : {}) }) as VisibilityRule['conditions'][number];
  const applicationAs: DerivedValue = {
    key: 'applicationAs',
    cases: [
      { when: { match: 'all', conditions: [cond('dob', 'ageLt', 20)] }, value: 'youth' },
      { when: { match: 'any', conditions: [cond('exp', 'isChecked'), cond('dob', 'ageGte', 60)] }, value: 'transfer' },
    ],
    otherwise: 'adult',
  };
  const other: DerivedValue = { key: 'group', cases: [{ when: { match: 'all', conditions: [cond('exp', 'isChecked')] }, value: 'a' }] };

  it('derivedValuesReferencing finds the derived values with a case on the field', () => {
    expect(derivedValuesReferencing([applicationAs, other], 'dob').map(d => d.key)).toEqual(['applicationAs']);
    expect(derivedValuesReferencing([applicationAs, other], 'exp').map(d => d.key)).toEqual(['applicationAs', 'group']);
    expect(derivedValuesReferencing(undefined, 'dob')).toEqual([]);
  });

  it('removeDerivedReferencesTo drops a case whose conditions all go, never leaving an empty rule', () => {
    const [result, untouched] = removeDerivedReferencesTo([applicationAs, other], 'dob');
    expect(result.cases).toEqual([{ when: { match: 'any', conditions: [cond('exp', 'isChecked')] }, value: 'transfer' }]);
    expect(result.otherwise).toBe('adult');
    expect(untouched).toBe(other);
    expect(result.cases.every(c => c.when.conditions.length > 0)).toBe(true);
  });

  it('removeDerivedReferencesTo can leave a derived value without cases, and does not touch the input', () => {
    const before = JSON.stringify(other);
    expect(removeDerivedReferencesTo([other], 'exp')[0].cases).toEqual([]);
    expect(JSON.stringify(other)).toBe(before);
    expect(removeDerivedReferencesTo(undefined, 'exp')).toEqual([]);
  });

  it('findDerivedRuleIssues flags a missing controller, a retyped one and a stale option value', () => {
    const fields: Field[] = [
      f('dob', 'text', 0),
      f('exp', 'checkbox', 1),
      f('r', 'radio', 2, { options: [{ label: 'A', value: 'a' }] }),
    ];
    const byRadio: DerivedValue = { key: 'byRadio', cases: [{ when: { match: 'all', conditions: [cond('r', 'equals', 'gone')] }, value: 'x' }] };
    const byMissing: DerivedValue = { key: 'byMissing', cases: [{ when: { match: 'all', conditions: [cond('nope', 'isFilled')] }, value: 'x' }] };
    expect(findDerivedRuleIssues([applicationAs, byRadio, byMissing, other], fields)).toEqual([
      { index: 0, key: 'applicationAs', reason: 'staleOp' },
      { index: 1, key: 'byRadio', reason: 'staleValue' },
      { index: 2, key: 'byMissing', reason: 'missing' },
    ]);
  });

  it('findDerivedRuleIssues knows «Andere» of a choice controller', () => {
    const options = [{ label: 'Ja', value: 'yes' }];
    const derived: DerivedValue = {
      key: 'x', cases: [{ when: { match: 'all', conditions: [{ fieldId: 'c', op: 'equals', value: 'other' }] }, value: 'v' }],
    };
    expect(findDerivedRuleIssues([derived], [f('c', 'radio', 0, { options, allowOther: true })])).toEqual([]);
    expect(findDerivedRuleIssues([derived], [f('c', 'radio', 0, { options })])).toHaveLength(1);
  });

  it('findDerivedRuleIssues is quiet for sound cases and for rows not filled in yet', () => {
    const fields: Field[] = [f('dob', 'date', 0), f('exp', 'checkbox', 1)];
    const incomplete: DerivedValue = { key: 'x', cases: [{ when: { match: 'all', conditions: [{ fieldId: '', op: '' as ConditionOp }] }, value: '' }] };
    expect(findDerivedRuleIssues([applicationAs, other, incomplete], fields)).toEqual([]);
    expect(findDerivedRuleIssues(undefined, fields)).toEqual([]);
  });
});

describe('hasVisibilityRules (filler help)', () => {
  const rule: VisibilityRule = { match: 'all', conditions: [{ fieldId: 'a', op: 'isChecked' }] };

  it('is true when any field, a divider included, has a rule', () => {
    expect(hasVisibilityRules([f('a', 'checkbox', 0), f('b', 'text', 1, { visibleIf: rule })])).toBe(true);
    expect(hasVisibilityRules([f('a', 'checkbox', 0), f('d', 'divider', 1, { visibleIf: rule })])).toBe(true);
  });

  it('is false without rules, with an empty rule, and for legacy definitions without fields', () => {
    expect(hasVisibilityRules([f('a', 'checkbox', 0), f('b', 'text', 1)])).toBe(false);
    expect(hasVisibilityRules([f('b', 'text', 1, { visibleIf: { match: 'all', conditions: [] } })])).toBe(false);
    expect(hasVisibilityRules(undefined)).toBe(false);
    expect(hasVisibilityRules([])).toBe(false);
  });
});

describe('category choices (spec 1.204)', () => {
  const gender = { name: 'gender', items: [{ name: 'male' }, { name: 'female' }, { name: 'other' }] } as unknown as CategoryListModel;
  const subject = {
    name: 'contact_subject',
    items: ['Allgemeine Anfrage', 'Kursanmeldung', 'Bootshaus-Projekt', 'Jugendliche', 'Prävention', 'App Support'].map(name => ({ name })),
  } as unknown as CategoryListModel;
  const cat = (extra: Record<string, unknown> = {}) => f('a', 'category', 0, { categoryName: 'gender', ...extra }) as CategoryField;

  it('categoryChoices uses the item names as value and label', () => {
    expect(categoryChoices(cat(), gender)).toEqual([
      { label: 'male', value: 'male' }, { label: 'female', value: 'female' }, { label: 'other', value: 'other' },
    ]);
    expect(categoryChoices(cat(), undefined)).toEqual([]);
  });

  it('categoryChoices appends «Andere …» only with allowOther', () => {
    const field = cat({ categoryName: 'contact_subject', allowOther: true });
    const choices = categoryChoices(field, subject, 'Andere …');
    expect(choices).toHaveLength(7);
    expect(choices[6]).toEqual({ label: 'Andere …', value: 'other' });
    expect(categoryChoices(cat({ categoryName: 'contact_subject' }), subject)).toHaveLength(6);
  });

  it('categoryChoices keeps a real `other` item and adds no second one with allowOther', () => {
    expect(categoryChoices(cat(), gender).map(c => c.value)).toContain('other');
    const withOther = categoryChoices(cat({ allowOther: true }), gender, 'Andere …');
    expect(withOther.filter(c => c.value === 'other')).toEqual([{ label: 'other', value: 'other' }]);
    expect(withOther).toHaveLength(3);
  });

  it('conditionChoices adds «Andere …» for a category field with allowOther', () => {
    const field = cat({ categoryName: 'contact_subject', allowOther: true });
    expect(conditionChoices(field, [subject], 'Andere').at(-1)).toEqual({ label: 'Andere', value: 'other' });
  });

  it('conditionOpsFor offers the checkbox ops for a checkboxes display, else the choice ops', () => {
    expect(conditionOpsFor(cat({ display: 'checkboxes' }))).toEqual(['contains', 'notContains', 'isEmpty', 'isFilled']);
    expect(conditionOpsFor(cat({ display: 'radio' }))).toEqual(['equals', 'notEquals', 'in', 'notIn']);
    expect(conditionOpsFor(cat())).toEqual(['equals', 'notEquals', 'in', 'notIn']);
  });
});
