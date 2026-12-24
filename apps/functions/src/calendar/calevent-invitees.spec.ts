import { describe, expect, it } from 'vitest';
import { inviteeTenantPairs, shouldRecomputeEventInvitees } from './calevent-invitees';

const event = { tenants: ['scs'], startDate: '20261001', endDate: '20261001', state: 'planned' };

describe('shouldRecomputeEventInvitees', () => {
  it('is false on create', () => expect(shouldRecomputeEventInvitees(undefined, event)).toBe(false));
  it('is true on delete', () => expect(shouldRecomputeEventInvitees(event, undefined)).toBe(true));
  it('is true when the event is cancelled, locked, archived or moved', () => {
    expect(shouldRecomputeEventInvitees(event, { ...event, state: 'cancelled' })).toBe(true);
    expect(shouldRecomputeEventInvitees(event, { ...event, isLocked: true })).toBe(true);
    expect(shouldRecomputeEventInvitees(event, { ...event, isArchived: true })).toBe(true);
    expect(shouldRecomputeEventInvitees(event, { ...event, startDate: '20261002' })).toBe(true);
    expect(shouldRecomputeEventInvitees(event, { ...event, endDate: '20261003' })).toBe(true);
    expect(shouldRecomputeEventInvitees(event, { ...event, tenants: ['p13'] })).toBe(true);
  });
  it('is false for any other field', () => {
    expect(shouldRecomputeEventInvitees(event, { ...event, name: 'renamed', startTime: '10:00' })).toBe(false);
  });
});

describe('shouldRecomputeEventInvitees: imported events (1.240)', () => {
  const imported = { ...event, externalUid: 'uid-1' };
  it('is false when before and after are both imported, whatever changed (the nightly sync rewrites them)', () => {
    expect(shouldRecomputeEventInvitees(imported, { ...imported, state: 'cancelled', isArchived: true, startDate: '20261002' })).toBe(false);
  });
  it('still recomputes a delete, and a manual event that turns into or out of an imported one', () => {
    expect(shouldRecomputeEventInvitees(imported, undefined)).toBe(true);
    expect(shouldRecomputeEventInvitees(event, { ...imported, state: 'cancelled' })).toBe(true);
    expect(shouldRecomputeEventInvitees({ ...imported, externalUid: '' }, { ...imported, externalUid: '', state: 'cancelled' })).toBe(true);
  });
});

describe('inviteeTenantPairs', () => {
  it('keeps each pending (invitee, tenant) once and drops answered, archived and incomplete ones', () => {
    expect(inviteeTenantPairs([
      { inviteeKey: 'a', tenants: ['scs'], state: 'pending' },
      { inviteeKey: 'a', tenants: ['scs'], state: 'pending' },
      { inviteeKey: 'a', tenants: ['p13'], state: 'pending' },
      { inviteeKey: 'b', tenants: ['scs'], state: 'accepted' },
      { inviteeKey: 'c', tenants: ['scs'], state: 'pending', isArchived: true },
      { inviteeKey: '', tenants: ['scs'], state: 'pending' },
      { inviteeKey: 'd', state: 'pending' },
    ])).toEqual([{ personKey: 'a', tenantId: 'scs' }, { personKey: 'a', tenantId: 'p13' }]);
  });
});
