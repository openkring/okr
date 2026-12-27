import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EsignCollection, MeetingCollection } from '@okr/shared-models';
import { FakeFirestore } from '../security/testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
const mail = vi.hoisted(() => ({ send: vi.fn() }));
/** nothing leaves this test */
const http = vi.hoisted(() => ({ asked: [] as string[] }));
vi.mock('axios', async (importOriginal) => {
  const refuse = async (url: string) => { http.asked.push(url); throw new Error('no network in this test'); };
  return { ...(await importOriginal<typeof import('axios')>()), default: { get: refuse, post: refuse, put: refuse, delete: refuse, isAxiosError: () => false } };
});
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));
vi.mock('../_shared/secure-call', () => ({ onSecureCall: (_n: string, _o: unknown, h: unknown) => h }));
vi.mock('../auth/email-transport', () => ({ sendEmailViaProvider: mail.send }));

import { clientRunOptions, esignSendDocument } from './esign-send-document';
import { esignScanPredefined } from './esign-scan-predefined';
import { assertEsignAccess, assertStoragePathAccess, isContractRun } from './shared';
import { approveSignedMeeting } from './esign-archive-signed';
import { esignSendByEmail } from './esign-send-by-email';
import { esignDelete } from './esign-delete';
import { esignGetDocumentDetails } from './esign-get-document-details';
import { esignResendInvitation } from './esign-resend-invitation';

type Handler = (req: unknown) => Promise<unknown>;
const call = (callable: unknown, uid: string, data: unknown): Promise<unknown> =>
  (callable as Handler)({ auth: { uid, token: {} }, data });
const contractRun = { tenantId: 'scs', ownerUserId: 'formerTreasurerOwner', sourceRef: 'contract-document.d1' };
const sendByEmail = (uid: string): Promise<unknown> => (esignSendByEmail as unknown as Handler)({
  auth: { uid, token: {} },
  data: { esignId: 'e1', recipients: ['anna@example.com'], includeSignedPdf: false },
});

beforeEach(() => {
  const db = new FakeFirestore();
  dbRef.current = db;
  http.asked = [];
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

describe('contract runs', () => {
  beforeEach(() => {
    const db = dbRef.current as FakeFirestore;
    db.seed('users/treasurer', { tenants: ['scs'], roles: { treasurer: true } });
    db.seed('users/formerTreasurerOwner', { tenants: ['scs'] });
    db.seed('users/treasurerOtherTenant', { tenants: ['p13'], roles: { treasurer: true } });
    db.seed(`${EsignCollection}/c1`, { ...contractRun, documentName: 'Vertrag', deepsignDocumentId: 'd2', documentStatus: 'signed' });
  });

  it('are recognised by their source', () => {
    expect(isContractRun(contractRun)).toBe(true);
    for (const sourceRef of ['meeting.m1', 'approval.ap1', 'contract-documents.d1', undefined]) {
      expect(isContractRun({ sourceRef })).toBe(false);
    }
  });

  it('are open to the treasurers and admins of their tenant only, not to the mere owner', async () => {
    for (const uid of ['member', 'privileged', 'formerTreasurerOwner', 'treasurerOtherTenant', 'stranger', 'nobody']) {
      await expect(assertEsignAccess(uid, contractRun), uid).rejects.toMatchObject({ code: 'permission-denied' });
    }
    for (const uid of ['treasurer', 'admin']) {
      await expect(assertEsignAccess(uid, contractRun), uid).resolves.toBeUndefined();
    }
    await expect(assertEsignAccess('treasurer', { sourceRef: 'contract-document.d1' })).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('leave other runs to the members of the tenant', async () => {
    for (const sourceRef of ['meeting.m1', 'document.d1', '', undefined]) {
      await expect(assertEsignAccess('member', { tenantId: 'scs', sourceRef }), sourceRef).resolves.toBeUndefined();
      await expect(assertEsignAccess('owner', { tenantId: 'other', ownerUserId: 'owner', sourceRef }), sourceRef).resolves.toBeUndefined();
    }
  });

  it.each([
    ['the details', esignGetDocumentDetails, { esignId: 'c1' }],
    ['another invitation', esignResendInvitation, { esignId: 'c1', signeeId: 's1' }],
  ])('give %s to nobody without the role', async (_what, callable, data) => {
    for (const uid of ['member', 'privileged', 'formerTreasurerOwner', 'treasurerOtherTenant']) {
      await expect(call(callable, uid, data), uid).rejects.toMatchObject({ code: 'permission-denied' });
    }
    expect(http.asked).toEqual([]);
  });

  it('are never mailed or deleted', async () => {
    await expect(call(esignSendByEmail, 'treasurer', { esignId: 'c1', recipients: ['anna@example.com'], includeSignedPdf: false }))
      .rejects.toMatchObject({ code: 'failed-precondition' });
    await expect(call(esignDelete, 'admin', { esignId: 'c1' })).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(mail.send).not.toHaveBeenCalled();
    expect((await (dbRef.current as FakeFirestore).collection(EsignCollection).doc('c1').get()).exists).toBe(true);
  });
});

describe('runs of the approval workflow', () => {
  const run = { tenantId: 'scs', ownerUserId: 'member', sourceRef: 'approval.a1', documentName: 'Antrag', deepsignDocumentId: 'd3', documentStatus: 'signed' };
  const callables: [string, unknown, Record<string, unknown>][] = [
    ['details', esignGetDocumentDetails, {}], ['another invitation', esignResendInvitation, { signeeId: 's1' }],
    ['a mail', esignSendByEmail, { recipients: ['anna@example.com'], includeSignedPdf: false }], ['a deletion', esignDelete, {}],
  ];
  beforeEach(() => {
    const db = dbRef.current as FakeFirestore;
    db.seed('users/contentAdmin', { tenants: ['scs'], roles: { contentAdmin: true } });
    db.seed('users/treasurer', { tenants: ['scs'], roles: { treasurer: true } });
    db.seed('users/contentAdminOtherTenant', { tenants: ['p13'], roles: { contentAdmin: true } });
    db.seed(`${EsignCollection}/a1`, run);
  });
  it.each(callables)('%s: refused without the role, also to the owner', async (_what, callable, data) => {
    for (const uid of ['member', 'treasurer', 'contentAdminOtherTenant', 'stranger', 'nobody']) {
      await expect(call(callable, uid, { esignId: 'a1', ...data }), uid).rejects.toMatchObject({ code: 'permission-denied' });
    }
    expect([http.asked, mail.send.mock.calls]).toEqual([[], []]);
    expect((dbRef.current as FakeFirestore).dump(`${EsignCollection}/a1`)).toEqual(run);
  });
  it.each(['contentAdmin', 'privileged', 'admin'])('are open to a %s of the tenant', async (uid) => {
    await expect(assertEsignAccess(uid, run)).resolves.toBeUndefined();
    await expect(call(esignSendByEmail, uid, { esignId: 'a1', recipients: ['anna@example.com'], includeSignedPdf: false })).resolves.toEqual({ success: true });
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
