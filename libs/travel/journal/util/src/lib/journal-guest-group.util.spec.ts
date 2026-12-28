import { describe, expect, it } from 'vitest';

import { groupMemberKeys, splitGroupGuests } from './journal-guest-group.util';

const member = (personKey: string, email = `${personKey}@example.ch`) => ({ personKey, email });
const nobody = { personKeys: [], emails: [] };

describe('splitGroupGuests', () => {
  it('leaves out who is a guest already', () => {
    const split = splitGroupGuests([member('anna'), member('ben')], { personKeys: ['anna'], emails: [] }, []);
    expect(split).toEqual({ add: [member('ben')], already: 1, noEmail: 0 });
  });

  it('adds somebody who is twice in the group only once', () => {
    expect(splitGroupGuests([member('anna'), member('anna')], nobody, [])).toEqual({ add: [member('anna')], already: 0, noEmail: 0 });
  });

  it('knows a guest invited by email in any spelling', () => {
    const split = splitGroupGuests([member('anna', 'Anna@Example.ch ')], { personKeys: ['small'], emails: [' anna@example.CH'] }, []);
    expect(split).toEqual({ add: [], already: 1, noEmail: 0 });
  });

  it('adds both persons of a couple with one address', () => {
    const couple = [member('anna', 'wir@example.ch'), member('ben', 'wir@example.ch')];
    expect(splitGroupGuests(couple, nobody, []).add).toEqual(couple);
  });

  it('counts members without an email and does not add them', () => {
    // an empty email of a listed guest matches nobody
    expect(splitGroupGuests([member('anna', ''), member('ben', '  ')], { personKeys: [], emails: [''] }, [])).toEqual({ add: [], already: 0, noEmail: 2 });
  });

  it('counts a guest without an email as already on the list', () => {
    expect(splitGroupGuests([member('anna', '')], { personKeys: ['anna'], emails: [] }, [])).toEqual({ add: [], already: 1, noEmail: 0 });
  });

  it('never makes an author a guest', () => {
    expect(splitGroupGuests([member('bruno'), member('anna')], nobody, ['bruno'])).toEqual({ add: [member('anna')], already: 0, noEmail: 0 });
  });

  it('adds nothing in a second run', () => {
    const group = [member('anna'), member('ben'), member('carl', '')];
    const first = splitGroupGuests(group, nobody, []);
    const second = splitGroupGuests(group, { personKeys: first.add.map((m) => m.personKey), emails: [] }, []);
    expect(second).toEqual({ add: [], already: 2, noEmail: 1 });
  });
});

describe('groupMemberKeys', () => {
  const today = '20261228';
  const row = (memberKey: string, over = {}) => ({ memberKey, memberModelType: 'person' as const, memberIsDeceased: false, isArchived: false, dateOfExit: '99991231', ...over });

  it('takes current, living persons, each once', () => {
    expect(groupMemberKeys([
      row('anna'), row('anna'), row('ben', { dateOfExit: '' }), row('left', { dateOfExit: '20200101' }), row('gone', { isArchived: true }),
      row('dead', { memberIsDeceased: true }), row('club', { memberModelType: 'org' }), row(''),
    ], today)).toEqual(['anna', 'ben']);
  });

  it('reads an older membership without the deceased flag', () => {
    expect(groupMemberKeys([row('anna', { memberIsDeceased: undefined })], today)).toEqual(['anna']);
  });
});
