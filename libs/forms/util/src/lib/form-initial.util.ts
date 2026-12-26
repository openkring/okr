import { BaseType, Field, OTHER_OPTION_VALUE } from '@okr/shared-models';
import { isModelSelect, modelSelectKeyOf } from '@okr/shared-util-core';

import { isInputField } from './field-kind';
import { defaultFor } from './field-validators';

/** The answers of a form by key: every field's value, the «Andere» texts (`<key>Other`) and the picked records (`<key>Key`). */
type Answers = Record<string, unknown>;

/** The key of the «Andere» text of a field (spec §9). */
export function otherKeyOf(field: { key: string }): string {
  return field.key + 'Other';
}

/** «Andere …» picked: the reserved value, or a list holding it (checkbox group). */
export function isOtherValue(value: unknown): boolean {
  return Array.isArray(value) ? value.includes(OTHER_OPTION_VALUE) : value === OTHER_OPTION_VALUE;
}

/** Whether the field has an «Andere» text. */
export function allowsOther(field: Field): boolean {
  return field.type === 'category' && field.allowOther === true;
}

/** The keys of the fields that hold an answer. */
export function inputKeysOf(fields: readonly Field[]): ReadonlySet<string> {
  return new Set(fields.filter(isInputField).map(f => f.key));
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function textOf(values: Answers, key: string): string {
  const value = hasOwn(values, key) ? values[key] : undefined;
  return typeof value === 'string' ? value : '';
}

/**
 * The answers a form starts with: the field's value in `prefill`, else its default. A picker also gets `<key>Key` (the
 * okey of the picked record), a category with «Andere …» its text `<key>Other`; both come from `prefill` only together
 * with the answer they belong to, are '' otherwise, and never overwrite a real field with that key.
 *
 * `prefill` holds saved answers or the values of a public link. A link cannot set `<key>Key` or `<key>Other`:
 * `parsePrefillParams` only returns the keys of link-fillable fields.
 */
export function initialAnswers(fields: Field[], prefill: Record<string, unknown>): Record<string, unknown> {
  const inputKeys = inputKeysOf(fields);
  const answers: Answers = {};
  for (const field of fields) {
    // Display-only elements (label, divider) hold no value — no answer, not submitted.
    if (!isInputField(field)) continue;
    const value = hasOwn(prefill, field.key) ? prefill[field.key] : defaultFor(field);
    answers[field.key] = value;
    if (isModelSelect(field) && !inputKeys.has(modelSelectKeyOf(field))) {
      const hasName = typeof value === 'string' && value.trim() !== '';
      answers[modelSelectKeyOf(field)] = hasName ? textOf(prefill, modelSelectKeyOf(field)) : '';
    }
    if (allowsOther(field) && !inputKeys.has(otherKeyOf(field))) {
      answers[otherKeyOf(field)] = isOtherValue(value) ? textOf(prefill, otherKeyOf(field)) : '';
    }
  }
  return answers;
}

/**
 * The `prefill` of `initialAnswers` for a form on a page: the page's `fixed` answers win over the link's (an «Andere»
 * text of the replaced answer goes with it), and an implicit field takes its value from `implicit` only.
 */
export function startValues(
  fields: Field[],
  prefill: Record<string, unknown>,
  implicit: Record<string, BaseType>,
  fixed: Record<string, string>,
): Record<string, unknown> {
  const inputKeys = inputKeysOf(fields);
  const values: Answers = { ...prefill, ...fixed };
  for (const field of fields) {
    if (field.type === 'implicit') {
      if (hasOwn(implicit, field.key)) values[field.key] = implicit[field.key];
      else delete values[field.key];
    } else if (hasOwn(fixed, field.key) && !inputKeys.has(otherKeyOf(field))) {
      delete values[otherKeyOf(field)];
    }
  }
  return values;
}
