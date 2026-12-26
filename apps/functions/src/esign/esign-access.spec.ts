import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EsignCollection, MeetingCollection } from '@okr/shared-models';
import { FakeFirestore } from '../security/testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
const mail = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));
vi.mock('../_shared/secure-call', () => ({ onSecureCall: (_n: string, _o: unknown, h: unknown) => h }));
vi.mock('../auth/email-transport', () => ({ sendEmailViaProvider: mail.send }));

import { clientRunOptions, esignSendDocument } from './esign-send-document';
import { esignScanPredefined } from './esign-scan-predefined';
import { assertStoragePathAccess } from './shared';
import { approveSignedMeeting } from './esign-archive-signed';
import { esignSendByEmail } from './esign-send-by-email';

type Handler = (req: unknown) => Promise<unknown>;
const sendByEmail = (uid: string): Promise<unknown> => (esignSendByEmail as unknown as Handler)({
  auth: { uid, token: {} },
  data: { esignId: 'e1', recipients: ['anna@example.com'], includeSignedPdf: false },
});

beforeEach(() => {
  const db = new FakeFirestore();
  dbRef.current = db;
  mail.send.mockReset().mockResolvedValue(undefined);
  db.seed('users/member', { tenants: ['scs'] });
  db.seed('users/privileged', { tenants: ['scs'], roles: { privileged: true } });
  db.seed('users/admin', { tenants: ['scs'], roles: { admin: true } });
  db.seed('users/stranger', { tenants: ['p13'], roles: { admin: true } });
  db.seed(`${EsignCollection}/e1`, {
    tenantId: 'scs', ownerUserId: 'owner', sourceRef: 'meeting.m1', documentName: 'Protokoll', deepsignDocumentId: 'd1',
  });
});

describe('esignSendByEmail', () => {
  it('refuses a user of another tenant and sends nothing', async () => {
    await expect(sendByEmail('stranger')).rejects.toMatchObject({ code: 'permission-denied' });
    expect(mail.send).not.toHaveBeenCalled();
  });

  it('lets a user of the tenant send the document', async () => {
    await expect(sendByEmail('member')).resolves.toEqual({ success: true });
    expect(mail.send).toHaveBeenCalledTimes(1);
  });
});

describe('clientRunOptions', () => {
  it('keeps every known option', () => {
    const options = {
      storagePath: 'tenants/scs/esign/staging/a.pdf', documentName: 'a.pdf', initiatorAliasName: 'SCS', comment: 'c',
      signatureMode: 'advanced', jurisdiction: 'zertes', sendMail: 'all', source: 'cf-generated', sourceRef: 'meeting.m1',
    };
    expect(clientRunOptions(options)).toEqual(options);
  });

  it('drops unknown keys and empty values', () => {
    expect(clientRunOptions({ storagePath: 'a.pdf', tenantId: 'p13', ownerUserId: 'x', esignId: 'x', other: true, comment: null, sourceRef: undefined }))
      .toEqual({ storagePath: 'a.pdf' });
  });

  it('refuses a sourceRef that is not a meeting', () => {
    for (const sourceRef of ['approval.ap1', 'contract-document.d1', 'xmeeting.m1', '', 7, ['meeting.m1']]) {
      expect(() => clientRunOptions({ storagePath: 'a.pdf', sourceRef })).toThrow(expect.objectContaining({ code: 'invalid-argument' }));
    }
  });

  it('refuses a missing or malformed request', () => {
    for (const data of [undefined, null, 'a.pdf', {}, { storagePath: { a: 1 } }]) {
      expect(() => clientRunOptions(data)).toThrow(expect.objectContaining({ code: 'invalid-argument' }));
    }
  });
});

describe('assertStoragePathAccess', () => {
  const allowed = (uid: string, path: string): Promise<void> => expect(assertStoragePathAccess(uid, path)).resolves.toBeUndefined();
  const refused = (uid: string, path: string): Promise<void> =>
    expect(assertStoragePathAccess(uid, path)).rejects.toMatchObject({ code: 'permission-denied' });

  it('allows the files of the own tenant only', async () => {
    for (const path of ['tenants/scs/esign/staging/a.pdf', 'tenant/scs/document/a.pdf']) {
      await allowed('member', path);
      await refused('stranger', path);
      await refused('nobody', path);
    }
  });

  it('allows a generated PDF for its owner and for privileged users of the tenant', async () => {
    const path = 'generated-docs/scs/member/a.pdf';
    await allowed('member', path);
    await allowed('privileged', path);
    await allowed('admin', path);
    await refused('stranger', path);
    await refused('member', 'generated-docs/scs/system/a.pdf');
    await refused('stranger', 'generated-docs/scs/stranger/a.pdf');
  });

  it('refuses private files and every other path', async () => {
    for (const path of ['tenant/scs/private/exports/a.zip', 'tenant/scsx/a.pdf', 'generated-docs/scs/a.pdf',
      'generated-docs-ephemeral/scs/a.pdf', 'forms/f1/a.pdf', 'scs/a.pdf', '']) {
      await refused('admin', path);
    }
  });
});

describe('the callables that read a stored file', () => {
  it('refuse a file of another tenant before starting anything', async () => {
    const data = { storagePath: 'tenants/scs/esign/staging/a.pdf', initiatorAliasName: 'X', source: 'user-upload' };
    for (const callable of [esignSendDocument, esignScanPredefined]) {
      await expect((callable as unknown as Handler)({ auth: { uid: 'stranger', token: {} }, data }))
        .rejects.toMatchObject({ code: 'permission-denied' });
    }
  });
});

describe('approveSignedMeeting', () => {
  const stateOf = async (key: string): Promise<unknown> =>
    (await (dbRef.current as FakeFirestore).collection(MeetingCollection).doc(key).get()).data()?.['state'];

  beforeEach(() => {
    (dbRef.current as FakeFirestore).seed(`${MeetingCollection}/m1`, { tenants: ['scs'], state: 'draft' });
  });

  it('approves the meeting of the same tenant', async () => {
    await approveSignedMeeting('e1', { sourceRef: 'meeting.m1', tenantId: 'scs' });
    expect(await stateOf('m1')).toBe('approved');
  });

  it('leaves a meeting alone when the run has another tenant or none', async () => {
    for (const tenantId of ['p13', '', undefined]) {
      await approveSignedMeeting('e1', { sourceRef: 'meeting.m1', tenantId });
      expect(await stateOf('m1')).toBe('draft');
    }
  });

  it('ignores a missing meeting and other sources', async () => {
    for (const sourceRef of ['meeting.gone', 'meeting.', 'approval.m1', undefined]) {
      await expect(approveSignedMeeting('e1', { sourceRef, tenantId: 'scs' })).resolves.toBeUndefined();
    }
    expect(await stateOf('m1')).toBe('draft');
    expect(await stateOf('gone')).toBeUndefined();
  });
});
