import { enforce, staticSuite, test } from 'vest';
import { stringValidations } from '@okr/shared-util-core';

import { SECURITY_EVENT_PAGE_I18N_KEYS } from './security-event-i18n';
import { SECURITY_NOTE_LENGTH } from './security-event-list.util';

/** Form model of the «Notiz hinzufügen» modal: free text, required, trimmed on save, at most 2000 characters. */
export interface SecurityEventNoteFormModel {
  note: string;
}

export function newSecurityEventNoteFormModel(): SecurityEventNoteFormModel {
  return { note: '' };
}

/** Mirrors the checks of `handleSecurityEvent` (action `note`): required after trimming, at most SECURITY_NOTE_LENGTH. */
export const securityEventNoteValidations = staticSuite((model: SecurityEventNoteFormModel) => {
  stringValidations('note', model.note, SECURITY_NOTE_LENGTH);
  test('note', SECURITY_EVENT_PAGE_I18N_KEYS.validation_note_required, () => {
    enforce(model.note).isNotBlank();
  });
});
