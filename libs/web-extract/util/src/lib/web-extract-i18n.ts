import { Signal } from '@angular/core';

import { ExtractErrorCode } from './web-extract.types';

const PFX = '@web-extract/feature.';

export const WEB_EXTRACT_I18N_KEYS = {
  title: PFX + 'title',
  intro: PFX + 'intro',
  save: PFX + 'save',
  reset: PFX + 'reset',
  reading: PFX + 'reading',
  saving: PFX + 'saving',
  empty: PFX + 'empty',
  inform: PFX + 'inform',
  hint: PFX + 'hint',
  section_relations: PFX + 'section.relations',
  section_persons: PFX + 'section.persons',
  section_personsCut: PFX + 'section.personsCut',
  field_dateOfBirth: PFX + 'field.dateOfBirth',
  field_dateOfFoundation: PFX + 'field.dateOfFoundation',
  field_summary: PFX + 'field.summary',
  field_movedTo: PFX + 'field.movedTo',
  field_portrait: PFX + 'field.portrait',
  field_logo: PFX + 'field.logo',
  field_email: PFX + 'field.email',
  field_phone: PFX + 'field.phone',
  field_postal: PFX + 'field.postal',
  field_web: PFX + 'field.web',
  image_loading: PFX + 'image.loading',
  image_failed: PFX + 'image.failed',
  image_rights: PFX + 'image.rights',
  relation_work: PFX + 'relation.work',
  relation_membership: PFX + 'relation.membership',
  relation_personal: PFX + 'relation.personal',
  match_certain: PFX + 'match.certain',
  match_uncertain: PFX + 'match.uncertain',
  match_new: PFX + 'match.new',
  match_label: PFX + 'match.label',
  match_samePerson: PFX + 'match.samePerson',
  match_sameOrg: PFX + 'match.sameOrg',
  match_create: PFX + 'match.create',
  match_skip: PFX + 'match.skip',
  result_saved: PFX + 'result.saved',
  result_nothing: PFX + 'result.nothing',
  result_failed: PFX + 'result.failed',
  error_invalid: PFX + 'error.invalid',
  error_notFound: PFX + 'error.notFound',
  error_unavailable: PFX + 'error.unavailable',
  error_gone: PFX + 'error.gone',
  error_insecure: PFX + 'error.insecure',
  error_refused: PFX + 'error.refused',
  error_noText: PFX + 'error.noText',
  error_failed: PFX + 'error.failed',
} satisfies Record<string, string>;

export type WebExtractI18n = { [K in keyof typeof WEB_EXTRACT_I18N_KEYS]: Signal<string> };

const ERROR_CODES: readonly ExtractErrorCode[] = ['invalid', 'notFound', 'unavailable', 'gone', 'insecure', 'refused', 'noText', 'failed'];

/** The message key for an error of `extractWebAddress`; anything without a known reason counts as failed. */
export function extractErrorKey(error: unknown): `error_${ExtractErrorCode}` {
  const reason = (error as { details?: { reason?: unknown } } | undefined)?.details?.reason;
  return `error_${ERROR_CODES.find((code) => code === reason) ?? 'failed'}`;
}
