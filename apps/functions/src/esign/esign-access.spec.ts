import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EsignCollection } from '@okr/shared-models';
import { FakeFirestore } from '../security/testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
const mail = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));
vi.mock('../_shared/secure-call', () => ({ onSecureCall: (_n: string, _o: unknown, h: unknown) => h }));
vi.mock('../auth/email-transport', () => ({ sendEmailViaProvider: mail.send }));

import { clientRunOptions } from './esign-send-document';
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
  db.seed('users/stranger', { tenants: ['p13'] });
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
