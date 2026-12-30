import { describe, expect, it } from 'vitest';
import { PersonModel } from '@okr/shared-models';

import { personDateCandidates } from './person-dates.util';

const person = (okey: string, over: Partial<PersonModel> = {}): PersonModel =>
  Object.assign(new PersonModel('scs'), { okey, firstName: 'Anna', lastName: 'Muster' }, over);

describe('personDateCandidates', () => {
  const persons = [person('p1'), person('p2', { isDeceased: true }), person('p3', { isDeceased: true }), person('kiosk', { isSystem: true })];

  it('lists every human with the date of birth, empty when it is not known', () => {
    const rows = personDateCandidates(persons, 'birth', new Map([['p1', '19800101'], ['p2', '19400101']]));
    expect(rows.map((r) => [r.id, r.date])).toEqual([['p1', '19800101'], ['p2', '19400101'], ['p3', '']]);
    expect(rows[0]).toMatchObject({ avatarKey: 'person.p1', firstName: 'Anna', name: 'Muster' });
  });

  it('lists only the deceased with the date of death', () => {
    const rows = personDateCandidates(persons, 'death', new Map([['p2', '20200101']]));
    expect(rows.map((r) => [r.id, r.date])).toEqual([['p2', '20200101'], ['p3', '']]);
  });
});
