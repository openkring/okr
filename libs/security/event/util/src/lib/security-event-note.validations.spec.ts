import { describe, expect, it } from 'vitest';

import { securityEventNoteValidations } from './security-event-note.validations';
import { SECURITY_NOTE_LENGTH } from './security-event-list.util';

describe('securityEventNoteValidations', () => {
  it('requires a note', () => {
    expect(securityEventNoteValidations({ note: '' }).hasErrors('note')).toBe(true);
  });

  it('rejects a note of blanks only', () => {
    expect(securityEventNoteValidations({ note: '   \n ' }).hasErrors('note')).toBe(true);
  });

  it('accepts a normal note', () => {
    expect(securityEventNoteValidations({ note: 'Mit Anna telefoniert, war sie selbst.' }).isValid()).toBe(true);
  });

  it('accepts the limit and rejects one character more', () => {
    expect(securityEventNoteValidations({ note: 'x'.repeat(SECURITY_NOTE_LENGTH) }).isValid()).toBe(true);
    expect(securityEventNoteValidations({ note: 'x'.repeat(SECURITY_NOTE_LENGTH + 1) }).hasErrors('note')).toBe(true);
  });
});
