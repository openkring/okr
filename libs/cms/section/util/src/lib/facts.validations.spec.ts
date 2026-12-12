import { describe, expect, it } from 'vitest';
import { staticSuite } from 'vest';

import { SectionFact } from '@okr/shared-models';

import { FACT_LABEL_LENGTH, FACT_VALUE_LENGTH, factsValidations } from './facts.validations';

const suite = staticSuite((facts: SectionFact[] | undefined) => factsValidations(facts));
const facts = (n: number): SectionFact[] => Array.from({ length: n }, (_, i) => ({ label: `L${i}`, value: `V${i}` }));

describe('factsValidations', () => {
  it('accepts no facts, a legacy undefined and a full list', () => {
    expect(suite(undefined).hasErrors()).toBe(false);
    expect(suite([]).hasErrors()).toBe(false);
    expect(suite(facts(12)).hasErrors()).toBe(false);
  });

  it('flags more than 12 facts under `facts`', () => {
    expect(suite(facts(13)).hasErrors('facts')).toBe(true);
  });

  it('files a missing label or value under the fact index', () => {
    const r = suite([{ label: ' ', value: 'a' }, { label: 'b', value: '' }, { label: 'c', value: 'd' }]);
    expect(r.hasErrors('facts[0].label')).toBe(true);
    expect(r.hasErrors('facts[1].value')).toBe(true);
    expect(r.hasErrors('facts[2].label')).toBe(false);
    expect(r.hasErrors('facts[2].value')).toBe(false);
  });

  it('accepts a label and a value at their caps', () => {
    expect(suite([{ label: 'x'.repeat(FACT_LABEL_LENGTH), value: 'y'.repeat(FACT_VALUE_LENGTH) }]).hasErrors()).toBe(false);
  });

  it('flags a label or a value over its cap as tooLong', () => {
    const r = suite([{ label: 'x'.repeat(FACT_LABEL_LENGTH + 1), value: 'y'.repeat(FACT_VALUE_LENGTH + 1) }]);
    expect(r.getErrors('facts[0].label')).toContain('tooLong');
    expect(r.getErrors('facts[0].value')).toContain('tooLong');
  });
});
