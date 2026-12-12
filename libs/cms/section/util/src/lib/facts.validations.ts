import { each, enforce, omitWhen, test } from 'vest';

import { COMMENT_LENGTH, LONG_NAME_LENGTH } from '@okr/shared-constants';
import { SECTION_FACTS_MAX, SectionFact } from '@okr/shared-models';

const PFX = '@cms/section/feature.validation.';

/** the name of a fact; the facts editor binds its maxLength to this constant */
export const FACT_LABEL_LENGTH = LONG_NAME_LENGTH;
/** the content of a fact; the facts editor binds its maxLength to this constant */
export const FACT_VALUE_LENGTH = COMMENT_LENGTH;

/**
 * Validates a facts list (hero side panel, tile card; spec 1.214 §5.2): at most SECTION_FACTS_MAX rows, each with a
 * label and a value. The list is filed under `facts`, a row's fields under `facts[i].label` / `facts[i].value`.
 * The label is capped at FACT_LABEL_LENGTH, the value at FACT_VALUE_LENGTH. A stored list that is absent counts as empty.
 */
export function factsValidations(facts: SectionFact[] | undefined): void {
  const list = Array.isArray(facts) ? facts : [];
  omitWhen(list.length === 0, () => {
    test('facts', PFX + 'factsTooMany', () => {
      enforce(list.length).lessThanOrEquals(SECTION_FACTS_MAX);
    });
    each(list, (fact, index) => {
      test(`facts[${index}].label`, PFX + 'factLabelRequired', () => {
        enforce(fact?.label?.trim()).isNotEmpty();
      });
      test(`facts[${index}].value`, PFX + 'factValueRequired', () => {
        enforce(fact?.value?.trim()).isNotEmpty();
      });
      omitWhen(typeof fact?.label !== 'string', () => {
        test(`facts[${index}].label`, 'tooLong', () => {
          enforce(fact.label).shorterThanOrEquals(FACT_LABEL_LENGTH);
        });
      });
      omitWhen(typeof fact?.value !== 'string', () => {
        test(`facts[${index}].value`, 'tooLong', () => {
          enforce(fact.value).shorterThanOrEquals(FACT_VALUE_LENGTH);
        });
      });
    });
  });
}
