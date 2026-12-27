import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type ChainDoc, earlierVersions, type SendForSignatureResponse, signatureOffer } from '@okr/business-contract-util';
import { AVATAR_INFO_SHAPE, type AvatarInfo, ContractModel, type Field } from '@okr/shared-models';

import { signerMismatch, startSignatureRun } from '../esign/esign-send-document';
import { renderDocument, type RenderSink } from '../pdf/render-document';
import { FakeDocRef, FakeFirestore, FakeTransaction } from '../security/testing/firestore-fake';
import { onContractRunChanged } from './contract-signing';
import { registerContractDocument } from './index';
import { sendContractForSignature } from './sign-contract';

// ── Firestore, both buckets and DeepSign in memory ──
const state = vi.hoisted(() => ({ db: undefined as unknown, files: new Map<string, string>(), onRender: undefined as (() => unknown) | undefined, onDownload: undefined as (() => unknown) | undefined }));
const defaultBucket = vi.hoisted(() => ({ writes: [] as string[], reads: [] as string[] }));
const deepSign = vi.hoisted(() => ({
  found: [] as { email?: string }[], uploads: [] as { file: string; name: string }[], started: [] as string[], withdrawn: [] as string[], deleted: [] as string[],
  logins: [] as { timeout?: number }[], configs: [] as { timeout?: number }[], removals: [] as { timeout?: number }[], onStart: undefined as (() => unknown) | undefined, onUpload: undefined as (() => unknown) | undefined, onRemove: undefined as ((what: 'withdraw' | 'delete') => unknown) | undefined,
}));
const { SIGNED_FILE, SIGNED_URL } = vi.hoisted(() => ({ SIGNED_FILE: '%PDF- signed by all', SIGNED_URL: 'https://deepsign.example/signed.pdf' }));
const logged = vi.hoisted(() => [] as unknown[]);

vi.mock('firebase-functions/params', async (original) => ({
  ...(await original<typeof import('firebase-functions/params')>()), defineSecret: (name: string) => ({ name, value: () => 'x' }),
}));
vi.mock('firebase-admin/firestore', async (original) => {
  const { FakeFieldValue } = await import('../security/testing/firestore-fake');
  return {
    ...(await original<typeof import('firebase-admin/firestore')>()), getFirestore: () => state.db,
    FieldValue: { delete: () => FakeFieldValue.delete(), arrayUnion: (...items: unknown[]) => FakeFieldValue.arrayUnion(...items), serverTimestamp: () => 'now' },
  };
});
vi.mock('firebase-admin/storage', () => ({
  getStorage: () => ({ bucket: () => ({ file: (path: string) => ({
    save: async () => { defaultBucket.writes.push(path); },
    download: async () => { defaultBucket.reads.push(path); return [Buffer.from('minutes')]; },
  }) }) }),
}));
vi.mock('firebase-functions/v2', async (original) => {
  const log = (...args: unknown[]) => { logged.push(args); };
  return { ...(await original<typeof import('firebase-functions/v2')>()), logger: { info: log, warn: log, error: log } };
});
vi.mock('../security/denials', () => ({ recordDenial: async () => undefined }));
vi.mock('../_storage/private-bucket', () => ({
  privateBucket: () => ({
    upload: async (content: string, { destination }: { destination: string }) => { state.files.set(destination, content); },
    file: (path: string) => ({
      download: async () => { await state.onDownload?.(); return [Buffer.from(state.files.get(path) ?? '')]; },
      delete: async () => { state.files.delete(path); },
      save: async (content: Buffer) => { state.files.set(path, content.toString()); },
      exists: async () => [state.files.has(path)],
      getMetadata: async () => [{ contentType: 'application/pdf', size: state.files.get(path)?.length }],
      createReadStream: () => Readable.from([Buffer.from(state.files.get(path) ?? '')]),
      getSignedUrl: async (options: object) => [JSON.stringify({ path, ...options })],
    }),
  }),
}));
vi.mock('../pdf/render-document', () => ({
  renderDocument: vi.fn(async (req: object, _uid: string, _tenantId: string, sink: RenderSink) => {
    await sink.bucket.upload(JSON.stringify(req), { destination: sink.path });
    await state.onRender?.();
  }),
}));
vi.mock('axios', () => ({
  default: {
    isAxiosError: (error: unknown) => (error as { isAxiosError?: boolean })?.isAxiosError === true,
    post: async (url: string, body: unknown, config: { timeout?: number }) => {
      // it expires at once, so that every login is seen
      if (url.includes('/auth/')) { deepSign.logins.push(config); return { data: { access_token: 't', expires_in: 0 } }; }
      const file = (body as FormData).get('file') as File;
      deepSign.uploads.push({ file: await file.text(), name: file.name });
      deepSign.configs.push(config);
      await deepSign.onUpload?.();
      return { data: { documentId: 'd1', documentStatus: 'draft', signees: deepSign.found, creationTime: '' } };
    },
    get: async (url: string) => ({ data: url === SIGNED_URL ? Buffer.from(SIGNED_FILE) : { documentStatus: 'signed', documentUrl: SIGNED_URL } }),
    put: async (url: string, _body: unknown, config: { timeout?: number }) => {
      if (url.endsWith('/withdraw')) { deepSign.removals.push(config); await deepSign.onRemove?.('withdraw'); deepSign.withdrawn.push(url); return {}; }
      deepSign.configs.push(config);
      await deepSign.onStart?.();
      deepSign.started.push(url);
      return {};
    },
    delete: async (url: string, config: { timeout?: number }) => { deepSign.removals.push(config); await deepSign.onRemove?.('delete'); deepSign.deleted.push(url); return {}; },
  },
}));

/** As in Firestore, a transaction reads first and writes afterwards. */
class Store extends FakeFirestore {
  public override runTransaction<T>(fn: (tx: FakeTransaction) => Promise<T>): Promise<T> {
    return super.runTransaction((tx) => {
      const read = tx.get.bind(tx);
      const get = (target: FakeDocRef) => {
        if (tx.writes.length > 0) throw new Error('a transaction reads before it writes');
        return read(target);
      };
      return fn(Object.assign(tx, { get, getAll: (...refs: FakeDocRef[]) => Promise.all(refs.map(get)) }) as FakeTransaction);
    });
  }
  public count(collection: string): number { return this.ids(collection).length; }
}
let store = new Store();

const avatar = (key: string, modelType: AvatarInfo['modelType'], name1: string, name2: string): AvatarInfo =>
  ({ ...AVATAR_INFO_SHAPE, key, modelType, name1, name2 });
const MUSTER = avatar('muster', 'org', '', 'Muster AG');
const BEISPIEL = avatar('beispiel', 'org', '', 'Beispiel GmbH');
const ANNA = avatar('anna', 'person', 'Anna', 'Muster');
const ME = avatar('me', 'person', 'Bruno', 'Beispiel');
const EMAILS = { anna: 'anna@example.com', me: 'bruno@example.com' };
const FIELD = { id: '1', key: 'honorar', label: 'Honorar', type: 'text', required: true } as Field;
const GENERATED = {
  templateKey: 't1', templateVersion: 2, answers: { honorar: 'tausend' }, recipient: MUSTER, contact: ANNA, sender: BEISPIEL,
  signers: [{ side: 'theirs', person: ANNA }, { side: 'ours', person: ME }],
};
const CHANGED = { code: 'aborted', details: { reason: 'contract-changed' } };

interface Send {
  step?: 'prepare' | 'start'; docKey?: string; baseDocKey?: string; contractKey?: string; fingerprint?: unknown; roles?: Record<string, boolean>; callerTenant?: string;
  emails?: Record<string, string>; found?: string[]; headSigning?: string; uploaded?: string; hash?: string; uid?: string; contract?: object; generated?: object; docState?: string;
  /** between the two steps */
  meanwhile?: () => void;
}
const doc = (key: string) => store.dump(`contract-documents/${key}`) as Record<string, unknown> & { signing: Record<string, unknown> };
const contract = () => store.dump('contracts/c1') as Record<string, unknown> & { documents: Record<string, unknown>[] };
const runs = () => store.ids('esignList').map((id) => store.dump(`esignList/${id}`) as Record<string, unknown>);
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const UPLOADED = 'tenant/bkg/contracts/c1/up.pdf';
const rendered = () => vi.mocked(renderDocument).mock.calls.at(-1)?.[0] as { templateVersion: number; payload: Record<string, unknown> };

function setup(over: Send): void {
  const { emails = EMAILS, headSigning, uploaded, hash = sha256('from Word'), docState = 'draft' } = over;
  const signing = headSigning ? { signing: { esignId: 'other', state: headSigning, startedAt: '20270101120000', startedBy: 'u2' } } : {};
  const head = uploaded ? 'up' : 'g1';
  const stored = { contractKey: 'c1', tenants: ['bkg'], priorVersionKey: '', version: '1', mimeType: 'application/pdf', fullPath: 'tenant/bkg/contracts/c1/g1.pdf' };
  store.seed('contract-documents/g1', { ...stored, generated: { ...GENERATED, ...over.generated }, ...(uploaded ? {} : signing) });
  if (uploaded) {
    store.seed('contract-documents/up', { ...stored, priorVersionKey: 'g1', version: '2', mimeType: uploaded, fullPath: UPLOADED, hash, ...signing });
    state.files.set(UPLOADED, 'from Word');
  }
  store.seed('contracts/c1', {
    tenants: ['bkg'], isArchived: false, name: 'Mandat', contractType: 'mandate', contractNumber: '2027-1', startDate: '20270201', endDate: '20271231',
    confidentiality: 'internal', isStrictlyConfidential: false, state: 'negotiating', notes: 'Notiz',
    parties: [{ role: 'internal', avatar: BEISPIEL }, { role: 'counterparty', avatar: MUSTER }],
    documents: [{ docKey: 'annex', role: 'annex', title: 'Anhang', docState: 'final' }, { docKey: head, role: 'contract', title: 'Mandat', docState }], ...over.contract,
  });
  for (const [key, email] of Object.entries(emails)) {
    store.seed(`addresses/${key}`, { addressChannel: 'email', isArchived: false, email, parentKey: `person.${key}`, tenants: ['bkg'] });
  }
  deepSign.found = (over.found ?? Object.values(emails)).map((email) => ({ email }));
}

/** One request as a treasurer of bkg, unless told otherwise; the pause after the previous one is over. */
async function request(data: Send): Promise<SendForSignatureResponse> {
  const { roles = { treasurer: true }, callerTenant = 'bkg', uid = 'u1', ...rest } = data;
  store.seed(`users/${uid}`, { tenants: [callerTenant], roles, personKey: 'me' });
  for (const id of store.ids('_rateLimits')) store.remove(`_rateLimits/${id}`);
  return await sendContractForSignature.run({
    auth: { uid, token: {} }, app: { appId: 'app' }, rawRequest: { headers: {} },
    data: { contractKey: 'c1', docKey: 'n1', baseDocKey: store.dump('contract-documents/up') ? 'up' : 'g1', ...rest },
  } as never) as SendForSignatureResponse;
}

/** Sets a contract up and sends it: both steps, as the app does, or only the first one. */
async function send(over: Send = {}): Promise<SendForSignatureResponse> {
  const { step = 'start', docKey, baseDocKey, contractKey, roles, callerTenant, meanwhile } = over;
  setup(over);
  const data = Object.fromEntries(Object.entries({ docKey, baseDocKey, contractKey, roles, callerTenant }).filter(([, value]) => value !== undefined)) as Send;
  const prepared = await request({ ...data, step: 'prepare' });
  if (step === 'prepare') return prepared;
  meanwhile?.();
  return request({ ...data, step, fingerprint: 'fingerprint' in over ? over.fingerprint : prepared.fingerprint });
}

beforeEach(() => {
  store = new Store();
  state.db = store;
  state.files.clear();
  state.onRender = undefined;
  state.onDownload = undefined;
  defaultBucket.writes.length = 0;
  defaultBucket.reads.length = 0;
  Object.assign(deepSign, { uploads: [], started: [], withdrawn: [], deleted: [], logins: [], configs: [], removals: [], onStart: undefined, onUpload: undefined, onRemove: undefined });
  logged.length = 0;
  vi.mocked(renderDocument).mockClear();
  const version = (number: number) => ({ version: number, status: 'published', html: '<p>{{honorar}}</p>', fields: [FIELD] });
  store.seed('templates/t1', { tenants: ['bkg'], name: 'Mandat', category: 'contract', status: 'published', currentVersion: 3 });
  store.seed('templates/t1/versions/2', version(2));
  store.seed('templates/t1/versions/3', version(3));
  store.seed('orgs/muster', { tenants: ['bkg'], name: 'Muster AG' });
  store.seed('orgs/beispiel', { tenants: ['bkg'], name: 'Beispiel GmbH' });
  store.seed('app-config/bkg', { ownerOrgId: 'beispiel' });
  store.seed('addresses/bank', { addressChannel: 'bankaccount', isArchived: false, isFavorite: true, iban: 'CH9300762011623852957', parentKey: 'org.beispiel', tenants: ['bkg'] });
  store.seed('persons/anna', { tenants: ['bkg'], firstName: 'Anna', lastName: 'Muster' });
  store.seed('persons/me', { tenants: ['bkg'], firstName: 'Bruno', lastName: 'Beispiel' });
});

describe('signerMismatch', () => {
  it('compares the addresses, not their spelling', () => {
    expect(signerMismatch([{ email: 'Anna@Example.com ' }], ['anna@example.com'])).toBe(false);
    expect(signerMismatch([{ email: 'b@x.ch' }, { email: 'a@x.ch' }], ['a@x.ch', 'b@x.ch'])).toBe(false);
  });
  it('sees a missing, another and a further signer', () => {
    expect(signerMismatch([], ['anna@example.com'])).toBe(true);
    expect(signerMismatch([{}], ['anna@example.com'])).toBe(true);
    expect(signerMismatch([{ email: 'a@x.ch' }, { email: 'a@x.ch' }], ['a@x.ch', 'b@x.ch'])).toBe(true);
    expect(signerMismatch([{ email: 'a@x.ch' }, { email: 'x@y.ch' }], ['a@x.ch'])).toBe(true);
  });
});

describe('prepare', () => {
  it('shows the signers and the exact file, and saves nothing', async () => {
    const answer = await send({ step: 'prepare' });
    expect(answer.signers).toEqual([
      { name: 'Anna Muster', email: 'anna@example.com', side: 'theirs' }, { name: 'Bruno Beispiel', email: 'bruno@example.com', side: 'ours' },
    ]);
    expect(JSON.parse(answer.url ?? '')).toMatchObject({ path: 'tenant/bkg/contract-previews/u1-signature-n1.pdf', action: 'read' });
    expect(answer.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(answer.esignId).toBeUndefined();
    expect(store.count('contract-documents')).toBe(1);
    expect(runs()).toEqual([]);
    expect(deepSign.uploads).toEqual([]);
  });
  it('links the uploaded file itself', async () => {
    const answer = await send({ step: 'prepare', uploaded: 'application/pdf' });
    expect(JSON.parse(answer.url ?? '').path).toBe('tenant/bkg/contracts/c1/up.pdf');
    expect(renderDocument).not.toHaveBeenCalled();
  });
});

describe('start, a generated file', () => {
  it('saves a final version and starts the run', async () => {
    const { esignId } = await send();
    expect(contract()).toMatchObject({ state: 'negotiating', notes: 'Notiz', name: 'Mandat' });
    expect(contract().documents).toEqual([
      { docKey: 'annex', role: 'annex', title: 'Anhang', docState: 'final' }, { docKey: 'n1', role: 'contract', title: 'Mandat', docState: 'final' },
    ]);
    expect(doc('n1')).toMatchObject({ priorVersionKey: 'g1', version: '2', generated: { templateVersion: 2, answers: { honorar: 'tausend' } } });
    expect(doc('n1').signing).toEqual({ esignId, state: 'running', startedAt: expect.stringMatching(/^\d{14}$/), startedBy: 'u1' });
    expect(runs()).toEqual([expect.objectContaining({
      esignId, tenantId: 'bkg', ownerUserId: 'u1', sourceRef: 'contract-document.n1', documentName: 'Mandat', initiatorAliasName: 'Beispiel GmbH', documentStatus: 'in-progress',
    })]);
    expect(deepSign.started).toHaveLength(1);
    expect(deepSign.uploads).toEqual([{ file: state.files.get(doc('n1')['fullPath'] as string), name: 'Mandat.pdf' }]);
    expect(doc('n1')['hash']).toBe(createHash('sha256').update(deepSign.uploads[0].file).digest('hex'));
  });
  it('keeps to the version of the template and never uses the default bucket', async () => {
    await send();
    expect(rendered().templateVersion).toBe(2);            // although 3 is published
    expect(JSON.stringify(rendered().payload)).toContain('#deepsign#anna@example.com#');
    expect(defaultBucket).toEqual({ writes: [], reads: [] });
  });
  it('prints the contract as it is now, equal in both steps', async () => {
    await send({ contract: { endDate: '20281130' } });
    const [first, second] = vi.mocked(renderDocument).mock.calls.map(([req]) => req);
    expect(second.payload).toEqual(first.payload);
    expect(first.payload?.['contract']).toMatchObject({ endDate: '30.11.2028' });
  });
  it('is not shared with the members, whatever the draft was', async () => {
    const shared = (docKey: string) => ({ contract: { documents: [{ docKey, role: 'contract', title: 'Mandat', docState: 'draft', sharedWithMembers: true }] } });
    await send(shared('g1'));
    expect(contract().documents).toEqual([{ docKey: 'n1', role: 'contract', title: 'Mandat', docState: 'final' }]);
    store.remove('contract-documents/n1');
    for (const id of store.ids('esignList')) store.remove(`esignList/${id}`);
    await send({ uploaded: 'application/pdf', ...shared('up') });
    expect(contract().documents).toEqual([{ docKey: 'up', role: 'contract', title: 'Mandat', docState: 'final' }]);
  });
  it('can be sent again after a refusal', async () => {
    await send({ headSigning: 'rejected' });
    expect(doc('n1').signing['state']).toBe('running');
  });
});

describe('start, an uploaded file', () => {
  it('sends the file itself, to the signers of the last generated version', async () => {
    const { esignId, signers } = await send({ uploaded: 'application/pdf', docState: 'redline' });
    expect(signers.map(({ name }) => name)).toEqual(['Anna Muster', 'Bruno Beispiel']);
    expect(deepSign.uploads).toEqual([{ file: 'from Word', name: 'Mandat.pdf' }]);
    expect(store.ids('contract-documents')).toEqual(['g1', 'up']);
    expect(doc('up').signing).toMatchObject({ esignId, state: 'running' });
    expect(contract().documents[1]).toEqual({ docKey: 'up', role: 'contract', title: 'Mandat', docState: 'final' });
    expect(runs()).toEqual([expect.objectContaining({ sourceRef: 'contract-document.up' })]);
  });
  it('is refused when it is no PDF', async () => {
    await expect(send({ uploaded: 'application/msword' })).rejects.toMatchObject({ details: { reason: 'not-a-pdf' } });
  });
  it('is sent once, and again after a failure', async () => {
    const first = await send({ uploaded: 'application/pdf' });
    expect((await request({ step: 'start', fingerprint: first.fingerprint ?? 'x' })).esignId).toBe(first.esignId);
    expect(deepSign.started).toHaveLength(1);
    store.tamper('contract-documents/up', { signing: { ...doc('up').signing, state: 'failed' } });
    const { fingerprint } = await request({ step: 'prepare', docKey: 'n2' });
    expect((await request({ step: 'start', docKey: 'n2', fingerprint })).esignId).not.toBe(first.esignId);
    expect(deepSign.started).toHaveLength(2);
  });
});

describe('refusals before anything is made', () => {
  const nothingHappened = () => {
    expect(renderDocument).not.toHaveBeenCalled();
    expect(deepSign.uploads).toEqual([]);
    expect(runs()).toEqual([]);
  };
  it('names two signers with one address', async () => {
    await expect(send({ emails: { anna: 'x@y.ch', me: 'X@y.ch' } })).rejects.toMatchObject({ details: { reason: 'same-email', names: ['Anna Muster', 'Bruno Beispiel'] } });
    nothingHappened();
  });
  it('names a signer without an address', async () => {
    await expect(send({ emails: { me: 'x@y.ch' } })).rejects.toMatchObject({ details: { reason: 'missing-email', names: ['Anna Muster'] } });
    nothingHappened();
  });
  it.each([['running', 'signing'], ['signed', 'signed'], ['filed', 'signed']])('refuses a file whose run is %s', async (headSigning, reason) => {
    await expect(send({ headSigning })).rejects.toMatchObject({ details: { reason } });
    await expect(send({ headSigning, uploaded: 'application/pdf' })).rejects.toMatchObject({ details: { reason } });
    nothingHappened();
  });
  it('refuses a file that was signed on paper', async () => {
    await expect(send({ docState: 'signed' })).rejects.toMatchObject({ details: { reason: 'signed' } });
    nothingHappened();
  });
  it('refuses a file that is not the newest one, and an archived contract', async () => {
    await expect(send({ baseDocKey: 'annex' })).rejects.toMatchObject(CHANGED);
    await expect(send({ contract: { isArchived: true } })).rejects.toMatchObject(CHANGED);
    nothingHappened();
  });
  it('refuses when a party was replaced in the contract', async () => {
    const parties = [{ role: 'internal', avatar: BEISPIEL }, { role: 'counterparty', avatar: ANNA }];
    await expect(send({ contract: { parties } })).rejects.toMatchObject({ details: { reason: 'parties-changed' } });
    await expect(send({ contract: { parties }, uploaded: 'application/pdf' })).rejects.toMatchObject({ details: { reason: 'parties-changed' } });
    nothingHappened();
  });
  it('is for treasurers and admins of the tenant only', async () => {
    await expect(send({ roles: { privileged: true } })).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(send({ callerTenant: 'other' })).rejects.toMatchObject({ code: 'not-found' });
    nothingHappened();
  });
  it('refuses an incomplete request', async () => {
    setup({});
    for (const wrong of [{ docKey: '' }, { docKey: undefined }, { docKey: 'a/b' }, { baseDocKey: '' }, { contractKey: '' }, { step: 'other' }, { step: 'start' },
      { docKey: 'n'.repeat(58) }, { baseDocKey: 'n'.repeat(58) }, { docKey: 'n 1' }, { contractKey: 'c'.repeat(65) }]) {
      await expect(request({ step: 'prepare', ...wrong } as Send), JSON.stringify(wrong)).rejects.toMatchObject({ code: 'invalid-argument' });
    }
    nothingHappened();
  });
});

describe('what the user has not seen is not sent', () => {
  const nothingSent = () => {
    expect(deepSign.uploads).toEqual([]);
    expect(runs()).toEqual([]);
    expect(store.dump('contract-documents/n1')).toBeUndefined();
    expect([...state.files.keys()].filter((path) => path.includes('/n1'))).toEqual([]);
  };
  it.each<[string, () => void]>([
    ['the end date', () => store.tamper('contracts/c1', { endDate: '20300101' })],
    ['an address', () => store.tamper('addresses/anna', { email: 'new@example.com' })],
    ['the name of a signer', () => store.tamper('persons/anna', { lastName: 'Neu' })],
    ['the account for the payment slip', () => store.tamper('addresses/bank', { iban: 'CH5604835012345678009' })],
    ['the use of the payment slip', () => store.tamper('templates/t1', { attachQrSlip: true })],
    ['the amount on the payment slip', () => store.tamper('templates/t1', { qrSlipWithAmount: true })],
  ])('refuses when %s was changed since', async (_what, meanwhile) => {
    await expect(send({ meanwhile })).rejects.toMatchObject(CHANGED);
    nothingSent();
  });
  it('refuses an uploaded file with another signer', async () => {
    const meanwhile = () => store.tamper('addresses/me', { email: 'new@example.com' });
    await expect(send({ uploaded: 'application/pdf', meanwhile })).rejects.toMatchObject(CHANGED);
    expect(doc('up').signing).toBeUndefined();
    nothingSent();
  });
  it('prints the account that was compared', async () => {
    store.tamper('templates/t1', { attachQrSlip: true });
    await send({ meanwhile: () => { state.onRender = () => store.tamper('addresses/bank', { iban: 'CH5604835012345678009' }); } });
    const overrides = vi.mocked(renderDocument).mock.calls.map((call) => call[5]);
    expect(overrides).toHaveLength(2);
    for (const used of overrides) expect(used).toMatchObject({ payee: { name: 'Beispiel GmbH', iban: 'CH9300762011623852957' }, attachQrSlip: true, qrSlipWithAmount: false });
  });
  it('refuses an uploaded file whose content is not the one that was stored', async () => {
    const changeFile = () => { state.files.set(UPLOADED, 'another text'); };
    await expect(send({ uploaded: 'application/pdf', meanwhile: changeFile })).rejects.toMatchObject(CHANGED);
    expect(doc('up').signing).toBeUndefined();
    nothingSent();
    await expect(request({ step: 'prepare' })).rejects.toMatchObject(CHANGED);
  });
  it('compares the content of an old file without a stored hash', async () => {
    const changeFile = () => { state.files.set(UPLOADED, 'another text'); };
    await expect(send({ uploaded: 'application/pdf', hash: '', meanwhile: changeFile })).rejects.toMatchObject(CHANGED);
    nothingSent();
    expect((await send({ uploaded: 'application/pdf', hash: '' })).esignId).toBeTruthy();
  });
  it('refuses when the contract is changed while the file is rendered', async () => {
    const meanwhile = () => { state.onRender = () => store.write('contracts/c1', { endDate: '20300101' }, true); };
    await expect(send({ meanwhile })).rejects.toMatchObject(CHANGED);
    nothingSent();
  });
});

describe('one run per file', () => {
  it('answers a repeated request with the run that exists', async () => {
    const { esignId } = await send();
    expect(await request({ step: 'start', fingerprint: 'x' })).toMatchObject({ esignId });
    expect(deepSign.started).toHaveLength(1);
    expect(store.ids('contract-documents')).toEqual(['g1', 'n1']);
  });
  it.each([undefined, 'application/pdf'])('gives two requests of one user the same run (%s)', async (uploaded) => {
    setup({ uploaded });
    const { fingerprint } = await request({ step: 'prepare' });
    await Promise.allSettled([request({ step: 'start', fingerprint }), request({ step: 'start', fingerprint })]);
    expect(deepSign.started).toHaveLength(1);
    expect(runs()).toHaveLength(1);
  });
  it.each([
    ['a generated file', undefined, 'contract-changed'], ['an uploaded file', 'application/pdf', 'signing'],
  ])('starts one run when two users send %s at the same time', async (_what, uploaded, reason) => {
    setup({ uploaded });
    const people = [{ uid: 'u1', docKey: 'n1' }, { uid: 'u2', docKey: 'n2' }];
    const starts: Send[] = [];
    for (const person of people) starts.push({ ...person, step: 'start', fingerprint: (await request({ ...person, step: 'prepare' })).fingerprint });
    // both have passed every check by now; only the transaction that saves is left to keep the second one out
    let waiting = 2;
    let open: () => void = () => undefined;
    const bothHere = new Promise<void>((resolve) => { open = resolve; });
    const meet = async () => {
      if (waiting === 0) return;
      if (--waiting === 0) { store.holdCommits(2); open(); }
      await bothHere;
    };
    if (uploaded) state.onDownload = meet;
    else state.onRender = meet;
    const retries = store.retries;
    const both = await Promise.allSettled(starts.map((start) => request(start)));
    expect(store.retries).toBe(retries + 1);
    expect(both.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(both.find(({ status }) => status === 'rejected')).toMatchObject({ reason: { details: { reason } } });
    expect(deepSign.started).toHaveLength(1);
    expect(runs()).toHaveLength(1);
  });
  it('refuses a key that belongs to another file', async () => {
    setup({});
    store.seed('contract-documents/n1', { contractKey: 'c1' });
    await expect(request({ step: 'prepare' })).rejects.toMatchObject(CHANGED);
  });
});

describe('a run that fails', () => {
  it('is not started when DeepSign found no signature fields', async () => {
    await expect(send({ found: [] })).rejects.toMatchObject({ details: { reason: 'signature-fields-missing' } });
    expect(deepSign.started).toEqual([]);
    expect(deepSign.deleted).toHaveLength(1);
    expect(deepSign.withdrawn).toEqual([]);
    expect(doc('n1').signing['state']).toBe('failed');
    expect(runs()).toEqual([expect.objectContaining({ documentStatus: 'error', errorMessage: 'signature-fields-missing' })]);
    // the same request does not try again
    await expect(request({ step: 'start', fingerprint: 'x' })).rejects.toMatchObject({ details: { reason: 'signature-fields-missing' } });
    expect(deepSign.uploads).toHaveLength(1);
  });
  it('is not started when an answer contains a signature field of somebody else', async () => {
    const answers = { honorar: 'tausend #deepsign#x@y.ch#' };
    await expect(send({ generated: { answers }, found: [...Object.values(EMAILS), 'x@y.ch'] })).rejects.toMatchObject({ details: { reason: 'signature-fields-missing' } });
    expect(deepSign.started).toEqual([]);
  });
  it('is not started when the user cancels it before its start', async () => {
    const cancel = () => { store.seed('contract-documents/n1', { ...doc('n1'), signing: { ...doc('n1').signing, state: 'withdrawn' } }); };
    await expect(send({ meanwhile: () => { deepSign.onUpload = cancel; } })).rejects.toMatchObject({ details: { reason: 'send-failed' } });
    expect([deepSign.started.length, deepSign.deleted.length]).toEqual([0, 1]);
    expect(doc('n1').signing['state']).toBe('withdrawn');
  });
  it('is withdrawn when the start gives no answer', async () => {
    const meanwhile = () => { deepSign.onStart = () => { throw Object.assign(new Error('timeout'), { isAxiosError: true, code: 'ECONNABORTED' }); }; };
    await expect(send({ meanwhile })).rejects.toMatchObject({ code: 'internal', details: { reason: 'send-failed' } });
    expect([deepSign.withdrawn.length, deepSign.deleted.length]).toEqual([1, 1]);
    expect(doc('n1').signing['state']).toBe('failed');
    await expect(request({ step: 'start', fingerprint: 'x' })).rejects.toMatchObject({ details: { reason: 'send-failed' } });
  });
  it('keeps the first error, and no address of a signer in the record or in the logs', async () => {
    const meanwhile = () => {
      deepSign.onStart = () => { throw Object.assign(new Error('400'), { isAxiosError: true, response: { status: 400, data: { signee: 'anna@example.com' } } }); };
      deepSign.onRemove = () => { throw new Error('anna@example.com cannot be removed'); };
    };
    await expect(send({ meanwhile })).rejects.toMatchObject({ details: { reason: 'send-failed' } });
    const [{ errorMessage, events }] = runs();
    expect(errorMessage).toBe('HTTP 400');
    expect(JSON.stringify([errorMessage, events, logged])).not.toContain('@example.com');
  });
  const NO_ANSWER = () => { throw Object.assign(new Error('timeout'), { isAxiosError: true, code: 'ECONNABORTED' }); };
  const UNCLEAR = { code: 'internal', details: { reason: 'send-unclear' } };
  it.each<[string, () => unknown]>([
    ['gives no answer', NO_ANSWER],
    ['is answered by a gateway', () => { throw Object.assign(new Error('504'), { isAxiosError: true, response: { status: 504 } }); }],
  ])('stays open when the start %s and the removal is not confirmed', async (_what, onStart) => {
    const meanwhile = () => { Object.assign(deepSign, { onStart, onRemove: NO_ANSWER }); };
    await expect(send({ meanwhile })).rejects.toMatchObject(UNCLEAR);
    expect(doc('n1').signing['state']).toBe('running');
    expect(runs()).toEqual([expect.objectContaining({ documentStatus: 'in-progress', deepsignDocumentId: 'd1' })]);
    // neither the same request nor a new one starts a second run
    await expect(request({ step: 'start', fingerprint: 'x' })).rejects.toMatchObject(UNCLEAR);
    await expect(request({ step: 'prepare', docKey: 'n2', baseDocKey: 'n1' })).rejects.toMatchObject({ details: { reason: 'signing' } });
    expect(deepSign.uploads).toHaveLength(1);
  });
  it.each([undefined, 'application/pdf'])('is not sent when the stored file is not the one that was checked (%s)', async (uploaded) => {
    // the file changes after the last check
    const meanwhile = () => {
      const run = store.runTransaction.bind(store);
      store.runTransaction = async (fn) => {
        const result = await run(fn);
        if (runs().length > 0 || doc(uploaded ? 'up' : 'n1')?.signing) for (const path of state.files.keys()) state.files.set(path, 'another text');
        return result;
      };
    };
    await expect(send({ uploaded, meanwhile })).rejects.toMatchObject(CHANGED);
    expect([deepSign.uploads, deepSign.started, deepSign.removals]).toEqual([[], [], []]);
    expect(doc(uploaded ? 'up' : 'n1').signing['state']).toBe('failed');
    expect(runs()).toEqual([expect.objectContaining({ documentStatus: 'error', errorMessage: 'contract-changed' })]);
    await expect(request({ step: 'start', fingerprint: 'x' })).rejects.toMatchObject(CHANGED);
  });
  it('stays open when the withdrawal was not confirmed, and the document is not deleted', async () => {
    const meanwhile = () => { Object.assign(deepSign, { onStart: NO_ANSWER, onRemove: (what: string) => (what === 'withdraw' ? NO_ANSWER() : undefined) }); };
    await expect(send({ meanwhile })).rejects.toMatchObject(UNCLEAR);
    expect(doc('n1').signing['state']).toBe('running');
    expect(deepSign.deleted).toEqual([]);
    expect(runs()).toEqual([expect.objectContaining({ documentStatus: 'in-progress', errorMessage: 'send-unclear' })]);
  });
  it.each([408, 429])('may have been started when the answer is %i', async (status) => {
    const onStart = () => { throw Object.assign(new Error(String(status)), { isAxiosError: true, response: { status } }); };
    await expect(send({ meanwhile: () => { Object.assign(deepSign, { onStart, onRemove: NO_ANSWER }); } })).rejects.toMatchObject(UNCLEAR);
    expect(doc('n1').signing['state']).toBe('running');
  });
  describe('when the user cancels it while it is started', () => {
    const cancel = () => { store.seed('contract-documents/n1', { ...doc('n1'), signing: { ...doc('n1').signing, state: 'withdrawn' } }); };
    it('is withdrawn at DeepSign', async () => {
      await expect(send({ meanwhile: () => { deepSign.onStart = cancel; } })).rejects.toMatchObject({ details: { reason: 'send-failed' } });
      expect([deepSign.started.length, deepSign.withdrawn.length]).toEqual([1, 1]);
      expect(doc('n1').signing['state']).toBe('withdrawn');
    });
    it('stays open when that is not confirmed', async () => {
      await expect(send({ meanwhile: () => { Object.assign(deepSign, { onStart: cancel, onRemove: NO_ANSWER }); } })).rejects.toMatchObject(UNCLEAR);
      expect(doc('n1').signing['state']).toBe('running');
      expect(runs()).toEqual([expect.objectContaining({ documentStatus: 'in-progress', errorMessage: 'send-unclear' })]);
    });
  });
  it('has failed when only the deletion was not confirmed', async () => {
    const meanwhile = () => { Object.assign(deepSign, { onStart: NO_ANSWER, onRemove: (what: string) => (what === 'delete' ? NO_ANSWER() : undefined) }); };
    await expect(send({ meanwhile })).rejects.toMatchObject({ details: { reason: 'send-failed' } });
    expect(doc('n1').signing['state']).toBe('failed');
    expect(runs()).toEqual([expect.objectContaining({ documentStatus: 'error', errorMessage: 'no answer (ECONNABORTED)' })]);
  });
  it('has failed when it was never started, also when the removal is not confirmed', async () => {
    deepSign.onRemove = NO_ANSWER;
    await expect(send({ found: [] })).rejects.toMatchObject({ details: { reason: 'signature-fields-missing' } });
    expect(doc('n1').signing['state']).toBe('failed');
    expect(runs()).toEqual([expect.objectContaining({ documentStatus: 'error' })]);
  });
  it('gives every call to DeepSign a time limit, and all of them fit into the time of the function', async () => {
    await expect(send({ meanwhile: () => { Object.assign(deepSign, { onStart: NO_ANSWER, onRemove: NO_ANSWER }); } })).rejects.toMatchObject(UNCLEAR);
    expect([deepSign.logins.length, deepSign.configs.length, deepSign.removals.length]).toEqual([2, 2, 1]);
    const limits = [...deepSign.logins, ...deepSign.configs, ...deepSign.removals].map(({ timeout }) => timeout ?? Infinity);
    // rendering: the browser, the content and the PDF have 30 s each
    const all = limits.reduce((sum, limit) => sum + limit, 3 * 30_000);
    const { timeoutSeconds } = (sendContractForSignature as unknown as { __endpoint: { timeoutSeconds: number } }).__endpoint;
    expect(all).toBeLessThan(timeoutSeconds * 1000);
  });
});

describe('runs of other kinds', () => {
  const MINUTES = { tenantId: 'bkg', storagePath: 'tenant/bkg/minutes.pdf', sourceRef: 'meeting.m1' };
  it('take the default bucket and any signer, without a time limit', async () => {
    deepSign.found = [{ email: 'a@x.ch' }];
    const { esignId } = await startSignatureRun(MINUTES);
    expect(defaultBucket.reads).toEqual(['tenant/bkg/minutes.pdf']);
    expect(deepSign.uploads).toEqual([{ file: 'minutes', name: 'minutes.pdf' }]);
    expect(store.dump(`esignList/${esignId}`)).toMatchObject({ documentStatus: 'in-progress', documentName: 'minutes.pdf' });
    expect([...deepSign.logins, ...deepSign.configs].some((config) => 'timeout' in config)).toBe(false);
    expect(deepSign.logins).toHaveLength(1);
  });
  it('keep their error text and are not removed from DeepSign', async () => {
    deepSign.found = [{ email: 'a@x.ch' }];
    deepSign.onStart = () => { throw Object.assign(new Error('400'), { isAxiosError: true, response: { status: 400, data: { a: 1 } } }); };
    await expect(startSignatureRun(MINUTES)).rejects.toMatchObject({ message: 'DeepSign upload failed: HTTP 400: {"a":1}' });
    expect(runs()).toEqual([expect.objectContaining({ documentStatus: 'error', errorMessage: 'HTTP 400: {"a":1}' })]);
    deepSign.onStart = () => { throw Object.assign(new Error('timeout'), { isAxiosError: true, code: 'ECONNABORTED' }); };
    await expect(startSignatureRun({ ...MINUTES, esignId: 'second' })).rejects.toMatchObject({ message: 'DeepSign upload failed: timeout' });
    expect(store.dump('esignList/second')).toMatchObject({ documentStatus: 'error', errorMessage: 'timeout' });
    expect(deepSign.removals).toEqual([]);
  });
});

describe('a contract from the sending to the signed file', () => {
  const upload = (over: object) => registerContractDocument.run({
    auth: { uid: 'u1', token: {} }, app: { appId: 'app' }, rawRequest: { headers: {} },
    data: { contractKey: 'c1', docKey: 'up2', fileName: 'neu.pdf', role: 'contract', title: 'Neu', ...over },
  } as never);
  const chain = (key: string): ChainDoc[] => (key ? [{ ...doc(key), okey: key } as unknown as ChainDoc, ...chain(String(doc(key)['priorVersionKey'] ?? ''))] : []);

  it('is sent, signed and filed, and the signed file takes nothing any more', async () => {
    const { esignId } = await send();
    expect(doc('n1').signing).toMatchObject({ esignId, state: 'running' });
    expect(contract().documents[1]).toMatchObject({ docKey: 'n1' });
    expect(contract().documents[1]['sharedWithMembers']).not.toBe(true);
    state.files.set('tenant/bkg/contracts/c1/up2.pdf', 'another file');
    for (const docState of ['final', 'signed']) {
      await expect(upload({ docState, priorVersionKey: 'n1' }), docState).rejects.toMatchObject({ details: { reason: 'signing' } });
    }

    // DeepSign reports the last signature
    const signedTime = { toDate: () => new Date('2027-02-03T10:00:00Z') };
    store.seed(`esignList/${esignId}`, { ...store.dump(`esignList/${esignId}`), documentStatus: 'signed', completionTime: signedTime });
    await onContractRunChanged(esignId ?? '', store.dump(`esignList/${esignId}`) as { documentStatus: string });

    expect(doc('n1').signing['state']).toBe('filed');
    expect(doc('n1_signed')).toMatchObject({ priorVersionKey: 'n1', signing: { esignId, state: 'filed' }, hash: sha256(SIGNED_FILE) });
    expect(contract()).toMatchObject({ state: 'active', signingDate: '20270203' });
    expect(contract().documents.map(({ docKey }) => docKey)).toEqual(['annex', 'n1_signed']);

    const before = [contract(), doc('n1_signed')];
    for (const docState of ['draft', 'redline', 'final', 'signed']) {
      await expect(upload({ docState, priorVersionKey: 'n1_signed' }), docState).rejects.toMatchObject({ code: 'failed-precondition', details: { reason: 'signed' } });
    }
    await expect(request({ step: 'prepare', docKey: 'n2', baseDocKey: 'n1_signed' })).rejects.toMatchObject({ code: 'failed-precondition' });
    expect([contract(), doc('n1_signed')]).toEqual(before);
    expect(store.ids('contract-documents').sort()).toEqual(['g1', 'n1', 'n1_signed']);

    const stored = Object.assign(new ContractModel('bkg'), contract());
    expect(signatureOffer(stored, chain('n1_signed'))).toBeUndefined();
    // a newer file beside the signed one: as in the list of earlier versions
    expect(earlierVersions([{ okey: 'x' } as ChainDoc, ...chain('n1_signed')]).map(({ docKey, state: label }) => [docKey, label]))
      .toEqual([['n1_signed', 'signed'], ['n1', 'sent'], ['g1', 'draft']]);
  });
});
