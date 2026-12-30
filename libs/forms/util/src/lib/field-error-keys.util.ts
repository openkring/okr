/** Validator error → shared validation text (`@shared/util-core.validation.*`, resolved by okr-error-note). */
const ERROR_KEYS: [string, string][] = [
  ['required', 'required'],
  ['email', 'validEmailFormat'],
  ['minlength', 'tooShort'],
  ['maxlength', 'tooLong'],
  ['phone', 'addressInvalidPhoneFormat'],
  ['iban', 'validIban'],
  ['ibanCountry', 'validIban'],
  ['ssn', 'validSSN'],
  ['min', 'minWrong'],
  ['max', 'maxWrong'],
  ['minDate', 'minWrong'],
  ['maxDate', 'maxWrong'],
];

/** The part of a Signal Forms field state the error note needs (structural: no `@angular/forms` in this lib). */
export interface AnswerState {
  invalid(): boolean;
  touched(): boolean;
  errors(): readonly { readonly kind: string }[];
}

/**
 * The first validation error of an answer as a `validation.*` key; empty until the user has touched the field.
 * Display elements (divider, label, paragraph) hold no answer, so there is no state and never an error.
 */
export function fieldErrorKeys(state: AnswerState | undefined): string[] {
  if (!state?.invalid() || !state.touched()) return [];
  const errors = state.errors();
  const match = ERROR_KEYS.find(([error]) => errors.some(e => e.kind === error));
  return [match ? match[1] : 'invalidValue'];
}
