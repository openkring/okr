import { beforeEach, describe, expect, it, vi } from 'vitest';
import { firstValueFrom, Observable, of, Subject } from 'rxjs';

vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@angular/core')>();
  return { ...actual, inject: vi.fn() };
});
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...await importOriginal<typeof import('firebase/firestore')>(), doc: vi.fn(() => 'ref'), runTransaction: vi.fn(),
}));
vi.mock('@okr/shared-data-access', () => ({ FirestoreService: class {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class {} }));

import { inject } from '@angular/core';
import { runTransaction } from 'firebase/firestore';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { CalEventCollection, CalEventModel, DbQuery, InvitationCollection, InvitationModel, UserModel } from '@okr/shared-models';

import { InvitationService } from './invitation.service';

const invitation = (okey: string, inviteeKey: string, caleventKey: string, name = okey) =>
  ({ okey, inviteeKey, caleventKey, name }) as InvitationModel;
const DB = [
  invitation('i1', 'anna', 'e1', 'Training'),
  invitation('i2', 'anna', 'e2', 'Ausflug'),
  invitation('i3', 'beat', 'e1', 'Training'),
  invitation('i4', 'cleo', 'e2', 'Ausflug'),
];
const filterOf = (query: DbQuery[], key: string) => query.find(q => q.key === key)?.value as string | string[] | undefined;
/** answers like the server: only what the query asks for */
const answer = (query: DbQuery[]) => DB.filter(inv => (['inviteeKey', 'caleventKey'] as const).every(key => {
  const value = filterOf(query, key);
  return value === undefined || (Array.isArray(value) ? value.includes(inv[key]) : value === inv[key]);
}));

const searchData = vi.fn<(collection: string, query: DbQuery[], orderBy: string, sortOrder?: string) => Observable<InvitationModel[]>>();
const getDataOnce = vi.fn<(collection: string, query: DbQuery[], orderBy: string) => Promise<InvitationModel[]>>();
const getDataFromServerStrict = vi.fn<(collection: string, query: DbQuery[]) => Promise<InvitationModel[]>>();
const updateModel = vi.fn();
const updateFields = vi.fn();
const updateFieldsFromStored = vi.fn();
const saveComment = vi.fn();
const okeys = (invitations: InvitationModel[]) => invitations.map(inv => inv.okey);

function service(): InvitationService {
  vi.mocked(inject).mockImplementation(((token: unknown) => {
    if (token === FirestoreService) return { firestore: {}, searchData, getDataOnce, getDataFromServerStrict, updateModel, updateFields, updateFieldsFromStored, saveComment };
    if (token === ENV) return { tenantId: 'scs' };
    return { translateAll: () => ({ update_conf: () => 'saved', update_error: () => 'not saved' }) };
  }) as typeof inject);
  return new InvitationService();
}

describe('InvitationService lists', () => {
  beforeEach(() => {
    searchData.mockReset().mockImplementation((_, query) => of(answer(query)));
    getDataOnce.mockReset().mockImplementation(async (_, query) => answer(query));
  });

  it('asks only for the given person, with the same query as the badge, sorted by name', async () => {
    expect(okeys(await firstValueFrom(service().listOfInvitees(['anna'])))).toEqual(['i2', 'i1']);
    expect(searchData).toHaveBeenCalledTimes(1);
    const [collection, query, orderBy, sortOrder] = searchData.mock.calls[0];
    expect([collection, orderBy, sortOrder]).toEqual([InvitationCollection, 'date', 'asc']);
    expect(query).toContainEqual({ key: 'inviteeKey', operator: '==', value: 'anna' });
    expect(query).toContainEqual({ key: 'isArchived', operator: '==', value: false });
    expect(filterOf(query, 'tenants')).toContain('scs');
  });

  it('joins several persons, each once, and skips empty keys', async () => {
    expect(okeys(await firstValueFrom(service().listOfInvitees(['anna', 'beat', 'anna', ''])))).toEqual(['i2', 'i1', 'i3']);
    expect(searchData).toHaveBeenCalledTimes(2);
  });

  it('stays live: a change of one person is passed on', () => {
    const anna$ = new Subject<InvitationModel[]>();
    searchData.mockImplementation((_, query) => filterOf(query, 'inviteeKey') === 'anna' ? anna$ : of(answer(query)));
    const seen: string[][] = [];
    service().listOfInvitees(['anna', 'beat']).subscribe(list => seen.push(okeys(list)));
    anna$.next([DB[0]]);
    anna$.next([]);
    expect(seen).toEqual([['i1', 'i3'], ['i3']]);
  });

  it('lists the invitations of one event without ordering in the query', async () => {
    expect(okeys(await firstValueFrom(service().listOfCalevent('e1')))).toEqual(['i1', 'i3']);
    expect(searchData.mock.calls[0][2]).toBe('none');
  });

  it('an empty scope reads nothing; only `all` reads the whole tenant', async () => {
    const invitations = service();
    expect(await firstValueFrom(invitations.listOfScope({}))).toEqual([]);
    expect(await firstValueFrom(invitations.listOfScope({ caleventKey: '', inviteeKeys: [], all: false }))).toEqual([]);
    expect(await firstValueFrom(invitations.listOfInvitees([]))).toEqual([]);
    expect(await firstValueFrom(invitations.listOfCalevent(''))).toEqual([]);
    expect(searchData).not.toHaveBeenCalled();
    expect(await firstValueFrom(invitations.listOfScope({ all: true }))).toHaveLength(4);
  });

  it('a scope of an event or a person reads just that', async () => {
    const invitations = service();
    expect(okeys(await firstValueFrom(invitations.listOfScope({ caleventKey: 'e2' })))).toEqual(['i2', 'i4']);
    expect(okeys(await firstValueFrom(invitations.listOfScope({ inviteeKeys: ['cleo'] })))).toEqual(['i4']);
  });

  it('reads the invitations of many events once, 15 keys per query', async () => {
    const keys = ['e1', 'e2', 'e1', ...Array.from({ length: 18 }, (_, i) => `x${i}`)];
    expect(await service().readOfCalevents(keys)).toHaveLength(4);
    expect(getDataOnce.mock.calls.map(call => filterOf(call[1], 'caleventKey')?.length)).toEqual([15, 5]);
    expect(searchData).not.toHaveBeenCalled();
  });

  it('reads nothing for no events', async () => {
    expect(await service().readOfCalevents([])).toEqual([]);
    expect(getDataOnce).not.toHaveBeenCalled();
  });
});

describe('InvitationService.readOfInvitee', () => {
  beforeEach(() => {
    getDataFromServerStrict.mockReset().mockImplementation(async (_, query) => answer(query));
  });

  it('reads the live invitations of one person from the server', async () => {
    expect(okeys(await service().readOfInvitee('anna'))).toEqual(['i1', 'i2']);
    const [collection, query] = getDataFromServerStrict.mock.calls[0];
    expect(collection).toBe(InvitationCollection);
    expect(query).toContainEqual({ key: 'isArchived', operator: '==', value: false });
    expect(filterOf(query, 'tenants')).toContain('scs');
  });

  it('throws when the server cannot be reached', async () => {
    getDataFromServerStrict.mockRejectedValue(new Error('unavailable'));
    await expect(service().readOfInvitee('anna')).rejects.toThrow('unavailable');
  });

  it('reads nothing without a person', async () => {
    expect(await service().readOfInvitee('')).toEqual([]);
    expect(getDataFromServerStrict).not.toHaveBeenCalled();
  });
});

describe('InvitationService.respond', () => {
  const user = { okey: 'u1', personKey: 'anna', firstName: 'Anna', lastName: 'Muster' } as UserModel;
  const pending = (extra: Partial<InvitationModel> = {}) =>
    ({ ...invitation('i1', 'anna', 'e1'), state: 'pending', respondedAt: '', ...extra }) as InvitationModel;
  /** the attendee list the given event would get */
  const update = vi.fn();
  const stored = { attendees: [{ person: { key: 'beat' }, state: 'accepted' }] } as unknown as CalEventModel;

  beforeEach(() => {
    updateModel.mockReset().mockResolvedValue('i1');
    updateFields.mockReset().mockResolvedValue('i1');
    updateFieldsFromStored.mockReset().mockImplementation(async (_collection, _key, decide) => decide(stored));
    saveComment.mockReset().mockResolvedValue(undefined);
    update.mockReset();
    vi.mocked(runTransaction).mockReset().mockImplementation((async (_db: unknown, body: (t: unknown) => Promise<void>) =>
      body({ get: async () => ({ exists: () => true, data: () => stored }), update })) as unknown as typeof runTransaction);
  });

  it('stops and returns false when the invitation cannot be written', async () => {
    updateModel.mockResolvedValue(undefined);
    const inv = pending({ actedByKey: 'cleo' });
    expect(await service().respond(inv, 'declined', user)).toBe(false);
    expect(updateFields).not.toHaveBeenCalled();
    expect(saveComment).not.toHaveBeenCalled();
    expect(runTransaction).not.toHaveBeenCalled();
    expect(inv).toEqual(pending({ actedByKey: 'cleo' }));   // the caller's copy is put back
  });

  it('puts back a copy that had no stamp, without leaving an empty one', async () => {
    updateModel.mockResolvedValue(undefined);
    const inv = pending();
    expect(await service().respond(inv, 'declined', user, undefined, 'cleo')).toBe(false);
    expect('actedByKey' in inv).toBe(false);
  });

  it('keeps the toasts of a normal answer', async () => {
    expect(await service().respond(pending(), 'declined', user)).toBe(true);
    const [, , , confirmMessage, errorMessage, , suppressErrorToast] = updateModel.mock.calls[0];
    expect([confirmMessage, errorMessage, suppressErrorToast]).toEqual(['saved', 'not saved', false]);
    expect(saveComment).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][1].attendees.map((a: { state: string }) => a.state)).toEqual(['accepted', 'declined']);
    expect(updateFieldsFromStored).not.toHaveBeenCalled();
  });

  it('a normal answer still throws when the event cannot be written', async () => {
    vi.mocked(runTransaction).mockRejectedValue(new Error('denied'));
    await expect(service().respond(pending(), 'declined', user)).rejects.toThrow('denied');
  });

  it('shows no toast in silent mode', async () => {
    expect(await service().respond(pending({ actedByKey: 'cleo' }), 'declined', user, undefined, undefined, { silent: true })).toBe(true);
    const [, , , confirmMessage, , , suppressErrorToast] = updateModel.mock.calls[0];
    expect([confirmMessage, suppressErrorToast]).toEqual([undefined, true]);
    expect(updateFields).not.toHaveBeenCalled();   // it has no silent mode
    // the stamp and the attendee entry, both with suppressErrorToast
    expect(updateFieldsFromStored.mock.calls.map(call => [call[0], call[1], call[4]]))
      .toEqual([[InvitationCollection, 'i1', true], [CalEventCollection, 'e1', true]]);
    const written = await updateFieldsFromStored.mock.results[1].value;
    expect(written.attendees.map((a: { state: string }) => a.state)).toEqual(['accepted', 'declined']);
    expect(saveComment).toHaveBeenCalledTimes(1);
  });

  it('returns false in silent mode when the event cannot be written', async () => {
    updateFieldsFromStored.mockResolvedValue(undefined);
    expect(await service().respond(pending(), 'declined', user, undefined, undefined, { silent: true })).toBe(false);
  });

  it('counts as written in silent mode when the event no longer exists', async () => {
    updateFieldsFromStored.mockResolvedValue(null);
    expect(await service().respond(pending(), 'declined', user, undefined, undefined, { silent: true })).toBe(true);
  });
});
