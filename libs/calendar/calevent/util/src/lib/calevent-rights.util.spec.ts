import { describe, expect, it } from 'vitest';
import { CaleventChangeFacts, mayChangeCalevent } from './calevent-rights.util';

const NONE: CaleventChangeFacts = {
  isEventAdmin: false,
  isPrivileged: false,
  isPageGroupAdmin: false,
  isCalendarGroupAdmin: false,
  isCourseTrainer: false,
  isResponsible: false,
  isExternal: false,
};

const RIGHTS = (Object.keys(NONE) as (keyof CaleventChangeFacts)[]).filter((k) => k !== 'isExternal');

describe('mayChangeCalevent', () => {
  it('is false when no fact holds', () => {
    expect(mayChangeCalevent(NONE)).toBe(false);
  });

  it.each(RIGHTS)('is true when only %s holds', (flag) => {
    expect(mayChangeCalevent({ ...NONE, [flag]: true })).toBe(true);
  });

  it('is false for an imported event, whatever rights hold', () => {
    const all = Object.fromEntries(RIGHTS.map((k) => [k, true])) as unknown as CaleventChangeFacts;
    expect(mayChangeCalevent({ ...all, isExternal: true })).toBe(false);
  });
});
