import { describe, expect, it } from 'vitest';
import { CaleventChangeFacts, mayChangeCalevent } from './calevent-rights.util';

const NONE: CaleventChangeFacts = {
  isEventAdmin: false,
  isPrivileged: false,
  isPageGroupAdmin: false,
  isCalendarGroupAdmin: false,
  isCourseTrainer: false,
  isResponsible: false,
};

describe('mayChangeCalevent', () => {
  it('is false when no fact holds', () => {
    expect(mayChangeCalevent(NONE)).toBe(false);
  });

  it.each(Object.keys(NONE) as (keyof CaleventChangeFacts)[])('is true when only %s holds', (flag) => {
    expect(mayChangeCalevent({ ...NONE, [flag]: true })).toBe(true);
  });
});
