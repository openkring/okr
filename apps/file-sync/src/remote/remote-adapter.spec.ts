import { describe, expect, it } from 'vitest';

import type { FolderModel, MembershipModel } from '@okr/shared-models';

import {
  currentGroups,
  fromSnapshot,
  groupAdminKeys,
  groupFolderRenamePayload,
  readOrUnreadable,
  refusing,
  RemoteRefusedError,
  RemoteUnavailableError,
  serverSnapshots,
  toReadError,
  toRemoteError,
  toWriteData,
} from './remote-adapter';

const TODAY = '20261201';

function membership(over: Partial<MembershipModel>): MembershipModel {
  return {
    okey: 'm1',
    orgKey: 'g1',
    orgName: 'Gruppe 1',
    orgModelType: 'group',
    dateOfEntry: '20200101',
    dateOfExit: '99991231',
    ...over,
  } as MembershipModel;
}

describe('currentGroups', () => {
  it('maps current group memberships to { okey, name }', () => {
    expect(currentGroups([membership({}), membership({ okey: 'm2', orgKey: 'g2', orgName: 'Gruppe 2' })], TODAY)).toEqual([
      { okey: 'g1', name: 'Gruppe 1' },
      { okey: 'g2', name: 'Gruppe 2' },
    ]);
  });

  it('leaves out memberships of orgs', () => {
    expect(currentGroups([membership({ orgModelType: 'org' })], TODAY)).toEqual([]);
  });

  it('leaves out ended and not yet started memberships', () => {
    expect(currentGroups([membership({ dateOfExit: '20251231' })], TODAY)).toEqual([]);
    expect(currentGroups([membership({ dateOfEntry: '20270101' })], TODAY)).toEqual([]);
  });

  it('keeps a membership with a planned exit in the future', () => {
    expect(currentGroups([membership({ dateOfExit: '20270630' })], TODAY)).toEqual([{ okey: 'g1', name: 'Gruppe 1' }]);
  });

  it('treats missing dates on legacy docs as open', () => {
    const legacy = membership({});
    delete (legacy as Partial<MembershipModel>).dateOfEntry;
    delete (legacy as Partial<MembershipModel>).dateOfExit;
    expect(currentGroups([legacy], TODAY)).toEqual([{ okey: 'g1', name: 'Gruppe 1' }]);
  });

  it('treats an entry date without an exit date as current', () => {
    const noExit = membership({});
    delete (noExit as Partial<MembershipModel>).dateOfExit;
    expect(currentGroups([noExit], TODAY)).toEqual([{ okey: 'g1', name: 'Gruppe 1' }]);
  });

  it('lists a group once even with two current memberships (e.g. two categories)', () => {
    expect(currentGroups([membership({}), membership({ okey: 'm2' })], TODAY)).toEqual([{ okey: 'g1', name: 'Gruppe 1' }]);
  });
});

describe('toRemoteError', () => {
  it('turns every SDK refusal into a RemoteRefusedError', () => {
    for (const code of ['permission-denied', 'storage/unauthorized', 'functions/permission-denied']) {
      const mapped = toRemoteError(Object.assign(new Error('raw sdk text'), { code }));
      expect(mapped).toBeInstanceOf(RemoteRefusedError);
      expect((mapped as RemoteRefusedError).code).toBe('permission-denied');
      expect(mapped.message).not.toContain('raw sdk text');
    }
  });

  it('passes other errors through unchanged', () => {
    const network = Object.assign(new Error('offline'), { code: 'unavailable' });
    expect(toRemoteError(network)).toBe(network);
    const plain = new Error('boom');
    expect(toRemoteError(plain)).toBe(plain);
  });

  it('wraps a thrown non-Error', () => {
    expect(toRemoteError('weird')).toBeInstanceOf(Error);
  });
});

describe('toReadError', () => {
  it('turns a refusal into RemoteUnavailableError only while App Check is unhealthy', () => {
    const denied = Object.assign(new Error('x'), { code: 'storage/unauthorized' });
    expect(toReadError(denied, () => false)).toBeInstanceOf(RemoteUnavailableError);
    expect(toReadError(denied, () => true)).toBe(denied);
  });

  it('never touches other errors', () => {
    const offline = Object.assign(new Error('offline'), { code: 'unavailable' });
    expect(toReadError(offline, () => false)).toBe(offline);
    expect(toRemoteError(offline, () => false)).toBe(offline);
  });
});

describe('refusing', () => {
  it('rejects with RemoteRefusedError instead of the raw permission error', async () => {
    await expect(refusing(() => Promise.reject(Object.assign(new Error('x'), { code: 'permission-denied' })))).rejects.toBeInstanceOf(RemoteRefusedError);
  });

  it('resolves with the value when the write succeeds', async () => {
    await expect(refusing(async () => 'ok')).resolves.toBe('ok');
  });
});

describe('readOrUnreadable', () => {
  it("returns 'unreadable' only for a Firestore permission-denied", async () => {
    await expect(readOrUnreadable(() => Promise.reject(Object.assign(new Error('x'), { code: 'permission-denied' })))).resolves.toBe('unreadable');
  });

  it('rethrows every other error', async () => {
    const offline = Object.assign(new Error('offline'), { code: 'unavailable' });
    await expect(readOrUnreadable(() => Promise.reject(offline))).rejects.toBe(offline);
  });

  it('passes a value or undefined through', async () => {
    await expect(readOrUnreadable(async () => undefined)).resolves.toBeUndefined();
    await expect(readOrUnreadable(async () => 'doc')).resolves.toBe('doc');
  });
});

describe('fromSnapshot / toWriteData', () => {
  it('re-attaches the document id as okey on read', () => {
    expect(fromSnapshot<{ okey: string; name: string }>('abc', { name: 'x' })).toEqual({ okey: 'abc', name: 'x' });
  });

  it('strips okey and undefined fields before a write', () => {
    expect(toWriteData({ okey: 'abc', name: 'x', title: undefined, isArchived: false })).toEqual({ name: 'x', isArchived: false });
  });
});

describe('groupFolderRenamePayload', () => {
  const folder = {
    okey: 'f1',
    name: 'Alt',
    title: '',
    description: 'Beschreibung',
    tags: 'a,b',
    membersMayUpload: true,
  } as FolderModel;

  it('keeps the fields updateGroupFolder would otherwise blank', () => {
    expect(groupFolderRenamePayload('scs', 'g1', folder, 'Neu')).toEqual({
      tenantId: 'scs',
      groupKey: 'g1',
      okey: 'f1',
      name: 'Neu',
      title: '',
      description: 'Beschreibung',
      tags: 'a,b',
      membersMayUpload: true,
    });
  });

  it('renames the title too when the folder shows its title (display name = title || name)', () => {
    expect(groupFolderRenamePayload('scs', 'g1', { ...folder, title: 'Anzeigename' }, 'Neu').title).toBe('Neu');
  });

  it('coalesces missing fields of legacy folders', () => {
    const legacy = { okey: 'f1', name: 'Alt' } as FolderModel;
    expect(groupFolderRenamePayload('scs', 'g1', legacy, 'Neu')).toEqual({
      tenantId: 'scs',
      groupKey: 'g1',
      okey: 'f1',
      name: 'Neu',
      title: '',
      description: '',
      tags: '',
      membersMayUpload: false,
    });
  });
});

describe('groupAdminKeys', () => {
  it('collects admins[].key and the adminKeys mirror once each', () => {
    const admin = (key: string) => ({ key, name1: '', name2: '', modelType: 'person', type: '', subType: '', label: '' }) as never;
    expect(groupAdminKeys({ admins: [admin('p1'), admin('')], adminKeys: ['p1', 'p2'] })).toEqual(['p1', 'p2']);
  });

  it('is empty for a missing group or a legacy group without admins', () => {
    expect(groupAdminKeys(undefined)).toEqual([]);
    expect(groupAdminKeys({})).toEqual([]);
  });
});

describe('serverSnapshots (I7)', () => {
  const snap = (fromCache: boolean) => ({ metadata: { fromCache }, docs: [{ id: 'a', data: () => ({ name: 'A' }) }] });

  it('ignores a snapshot served from the local cache', () => {
    const seen: unknown[] = [];
    serverSnapshots<{ okey: string; name: string }>((items) => seen.push(items))(snap(true));
    expect(seen).toEqual([]);
  });

  it('passes a server snapshot on, with okey', () => {
    const seen: unknown[] = [];
    serverSnapshots<{ okey: string; name: string }>((items) => seen.push(items))(snap(false));
    expect(seen).toEqual([[{ okey: 'a', name: 'A' }]]);
  });
});
