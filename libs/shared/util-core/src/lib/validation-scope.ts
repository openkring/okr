/**
 * The scope of the shared validation texts (libs/shared/util-core/src/i18n). okr-error-note looks
 * a bare Vest message ('required') up here; they were moved out of the main bundle to keep them
 * out of every app's startup download. Its own file, so okr-error-note does not pull in vest.
 */
export const SHARED_VALIDATION_PFX = '@shared/util-core.validation.';
