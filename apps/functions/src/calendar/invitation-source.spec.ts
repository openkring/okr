import { describe, expect, it, vi } from 'vitest';

// Which notification source the two pushes of invitation.ts carry (spec 1.241 §3): switching off
// invitations must not silence the answers to one's own event. Own file: the mocks would leak into
// invitation.spec.ts.

const fx = vi.hoisted(() => ({ notify: vi.fn(), event: {} as Record<string, unknown> }));

vi.mock('firebase-functions/v2/firestore', () => ({
  onDocumentCreated: (_options: unknown, handler: unknown) => handler,
  onDocumentWritten: (_options: unknown, handler: unknown) => handler,
}));
vi.mock('firebase-functions/params', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-functions/params')>()),
  projectID: { value: () => 'test' },
}));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => ({ collection: () => ({ doc: (id: string) => ({ get: async () => ({ id, data: () => fx.event }) }) }) }),
}));
vi.mock('../badge/person-part', () => ({ setBadgePartForPerson: vi.fn() }));
vi.mock('./answer-link', () => ({ answerFunctionUrl: () => '', invitationLinkSecret: { value: () => 's' }, respondUrl: () => 'https://example.test/r' }));
vi.mock('./invitation-ics', () => ({ gateOnlineMeeting: (event: unknown) => event, invitationIcs: () => ({}) }));
vi.mock('./index', () => ({ toCalEventDoc: () => ({}) }));
vi.mock('./deliver', () => ({ brandOf: () => ({}), eventUrl: () => '', notifyPersons: fx.notify, tenantLinks: async () => ({}) }));

import { onInvitationCreated, onInvitationWritten } from './invitation';

const invitation = { tenants: ['scs'], inviteeKey: 'p', inviterKey: 'q', caleventKey: 'e', state: 'pending' };
const sources = () => fx.notify.mock.calls.map((call) => (call[0] as { push: { source: string } }).push.source);

describe('invitation push sources', () => {
  it('a new invitation is `invitation`, an answer is `event`', async () => {
    fx.event = { tenants: ['scs'], name: 'Regatta', startDate: '29990101', notifyOnAnswer: true };
    const created = onInvitationCreated as unknown as (trigger: unknown) => Promise<void>;
    const written = onInvitationWritten as unknown as (trigger: unknown) => Promise<void>;
    const params = { invitationId: 'i' };

    await created({ data: { data: () => invitation }, params });
    await written({
      data: {
        before: { exists: true, data: () => invitation },
        after: { exists: true, data: () => ({ ...invitation, state: 'accepted' }) },
      },
      params,
    });

    expect(sources()).toEqual(['invitation', 'event']);
  });
});
