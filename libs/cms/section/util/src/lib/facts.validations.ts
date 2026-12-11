import { each, enforce, omitWhen, test } from 'vest';

import { SECTION_FACTS_MAX, SectionFact } from '@okr/shared-models';

const PFX = '@cms/section/feature.validation.';

/**
 * Validates a facts list (hero side panel, tile card; spec 1.214 §5.2): at most SECTION_FACTS_MAX rows, each with a
 * label and a value. The list is filed under `facts`, a row's fields under `facts[i].label` / `facts[i].value`.
 * Label and value carry no length cap. A stored list that is absent counts as empty.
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
    });
  });
}
