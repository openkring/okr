import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManageSigningResponse, SigningAction } from '@okr/business-contract-util';
import type { SigningInfo } from '@okr/shared-models';
import { DateFormat, getTodayStr, zurichStoreDate } from '@okr/shared-util-core';

import { esignArchiveSigned } from '../esign/esign-archive-signed';
import { type FakeDocRef, FakeFirestore, type FakeTransaction } from '../security/testing/firestore-fake';
import { nextSigningState, onContractRunChanged, runContractSigningCheck, syncContractSigning } from './contract-signing';
import { manageContractSigning } from './sign-contract';

// ── Firestore, both buckets and DeepSign in memory ──
const state = vi.hoisted(() => ({ db: undefined as unknown, files: new Map<string, string>(), onSave: undefined as (() => unknown) | undefined }));
const defaultBucket = vi.hoisted(() => ({ writes: [] as string[] }));
const deepSign = vi.hoisted(() => ({
  status: 'in-progress' as string, url: 'https://files.deepsign.test/signed' as string | undefined, content: '%PDF-1.7 signed', completionTime: undefined as string | undefined, signedTimes: [] as string[],
  asked: [] as string[], withdrawn: [] as string[], deleted: [] as string[], configs: [] as { timeout?: number; maxContentLength?: number }[], downloads: [] as string[],
  onStatus: undefined as (() => unknown) | undefined, onDownload: undefined as (() => unknown) | undefined,
  onWithdraw: undefined as (() => unknown) | undefined, onDelete: undefined as (() => unknown) | undefined,
}));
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
  getStorage: () => ({ bucket: () => ({ file: (path: string) => ({ save: async () => { defaultBucket.writes.push(path); } }) }) }),
}));
vi.mock('firebase-functions/v2', async (original) => {
  const log = (...args: unknown[]) => { logged.push(args); };
  return { ...(await original<typeof import('firebase-functions/v2')>()), logger: { info: log, warn: log, error: log } };
});
vi.mock('../security/denials', () => ({ recordDenial: async () => undefined }));
vi.mock('../_storage/private-bucket', () => ({
  privateBucket: () => ({ file: (path: string) => ({
    save: async (content: Buffer, options?: { preconditionOpts?: { ifGenerationMatch?: number } }) => {
      await state.onSave?.();
      if (options?.preconditionOpts?.ifGenerationMatch === 0 && state.files.has(path)) throw Object.assign(new Error('precondition'), { code: 412 });
      state.files.set(path, content.toString());
    },
    download: async () => [Buffer.from(state.files.get(path) ?? '')],
    delete: async () => { state.files.delete(path); },
  }) }),
}));
vi.mock('axios', () => ({
  default: {
    isAxiosError: (error: unknown) => (error as { isAxiosError?: boolean })?.isAxiosError === true,
    // the login expires at once, so that every one is seen
    post: async (_url: string, _body: unknown, config: object) => { deepSign.configs.push(config); return { data: { access_token: 't', expires_in: 0 } }; },
    get: async (url: string, config: object) => {
      deepSign.configs.push(config);
      if (!url.includes('/documents/')) {
        deepSign.downloads.push(url);
        await deepSign.onDownload?.();
        return { data: Buffer.from(deepSign.content) };
      }
      deepSign.asked.push(url.split('/').at(-1) ?? '');
      await deepSign.onStatus?.();
      const { status, url: documentUrl, completionTime } = deepSign;
      if (/^\d{3}$/.test(status)) throw Object.assign(new Error(status), { isAxiosError: true, response: { status: Number(status) } });
      return { data: { documentStatus: status, documentUrl, completionTime, signees: [{ email: 'anna@example.com' }, ...deepSign.signedTimes.map((signedTime) => ({ signedTime }))] } };
    },
    put: async (url: string, _body: unknown, config: object) => { deepSign.configs.push(config); await deepSign.onWithdraw?.(); deepSign.withdrawn.push(url); return {}; },
    delete: async (url: string, config: object) => { deepSign.configs.push(config); await deepSign.onDelete?.(); deepSign.deleted.push(url); return {}; },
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
}
let store = new Store();

type State = SigningInfo['state'];
const at = (iso: string) => ({ toDate: () => new Date(iso) });
/** as `getTodayStr` writes it, in the time zone of the process */
const minutesAgo = (minutes: number): string => {
  vi.useFakeTimers({ now: Date.now() - minutes * 60_000, toFake: ['Date'] });
  const text = getTodayStr(DateFormat.StoreDateTime);
  vi.useRealTimers();
  return text;
};
const NO_ANSWER = () => { throw Object.assign(new Error('timeout'), { isAxiosError: true, code: 'ECONNABORTED' }); };
const GENERATED = { templateKey: 't1', templateVersion: 2, answers: { honorar: 'tausend' } };
const SIGNEES = [
  { signeeId: 'a', email: 'anna@example.com', name: 'Anna Muster', signStatus: 'signed', signedTime: at('2026-12-24T10:00:00Z') },
  { signeeId: 'b', email: 'beat@example.com', name: 'Beat Muster', signStatus: 'signed', signedTime: at('2026-12-26T21:30:00Z') },
];

interface Setup {
  /** documentStatus of the run; null = no run */
  run?: string | null; runOver?: object; signing?: State; minutes?: number; contract?: object | null; listed?: string[]; roles?: Record<string, boolean>; docOver?: object; esignId?: string;
}
function setup({ run = 'in-progress', runOver = {}, signing = 'running', minutes = 60, contract = {}, listed = ['g2'], roles = { treasurer: true }, docOver = {}, esignId = 'e1' }: Setup = {}): void {
  store.seed('users/u1', { tenants: ['bkg'], roles, personKey: 'me' });
  store.seed('persons/me', { tenants: ['bkg'], firstName: 'Bruno', lastName: 'Beispiel' });
  if (contract) {
    store.seed('contracts/c1', {
      name: 'Mandat Muster', state: 'draft', tenants: ['bkg'], partyPersonKeys: ['anna'], isStrictlyConfidential: false, confidentiality: 'confidential', isArchived: false,
      parties: [], documents: listed.map((docKey) => ({ docKey, role: 'contract', title: `file ${docKey}`, docState: 'final' })), ...contract,
    });
  }
  store.seed('contract-documents/g2', {
    contractKey: 'c1', tenants: ['bkg'], version: '2', priorVersionKey: 'g1', generated: GENERATED,
    signing: { esignId, state: signing, startedAt: minutesAgo(minutes), startedBy: 'u1' }, ...docOver,
  });
  if (run !== null) {
    store.seed('esignList/e1', {
      tenantId: 'bkg', sourceRef: 'contract-document.g2', documentStatus: run, deepsignDocumentId: 'd1',
      ...(run === 'signed' ? { signees: SIGNEES, completionTime: at('2026-12-26T21:30:05Z') } : { signees: [] }), ...runOver,
    });
  }
}
const contract = () => store.dump('contracts/c1') as Record<string, unknown> & { documents: Record<string, unknown>[] };
const doc = (key = 'g2') => store.dump(`contract-documents/${key}`) as Record<string, unknown> & { signing: SigningInfo };
const run = () => store.dump('esignList/e1') as Record<string, unknown>;
const tasks = () => store.ids('tasks').map((id) => store.dump(`tasks/${id}`) as Record<string, unknown>);
const signedFiles = () => store.ids('contract-documents').filter((id) => id.endsWith('_signed'));
const sync = (askDeepSign = false) => syncContractSigning('g2', { askDeepSign });
const SIGNED_PATH = 'tenant/bkg/contracts/c1/g2_signed.pdf';

type Manage = { contractKey?: string; docKey?: string; action?: SigningAction };
const manage = (action: SigningAction, over: Manage & { uid?: string } = {}): Promise<ManageSigningResponse> => {
  const { uid = 'u1', ...data } = over;
  return (manageContractSigning as unknown as { run: (request: object) => Promise<ManageSigningResponse> })
    .run({ auth: { uid, token: {} }, app: { appId: 'app' }, rawRequest: { headers: {} }, data: { contractKey: 'c1', docKey: 'g2', action, ...data } });
};

beforeEach(() => {
  store = new Store();
  Object.assign(state, { db: store, onSave: undefined });
  state.files.clear();
  defaultBucket.writes.length = 0;
  logged.length = 0;
  Object.assign(deepSign, {
    status: 'in-progress', url: 'https://files.deepsign.test/signed', content: '%PDF-1.7 signed', completionTime: undefined, signedTimes: [], asked: [], withdrawn: [], deleted: [], configs: [], downloads: [],
    onStatus: undefined, onDownload: undefined, onWithdraw: undefined, onDelete: undefined,
  });
});

describe('nextSigningState', () => {
  const NOW = Date.now();
  const signing = (current: State, minutes: number): SigningInfo => ({ esignId: 'e1', state: current, startedAt: minutesAgo(minutes), startedBy: 'u1' });
  it.each<[string | undefined, State, number, State]>([
    ['signed', 'running', 60, 'signed'],
    ['rejected', 'running', 60, 'rejected'],
    ['withdrawn', 'running', 60, 'withdrawn'],
    ['error', 'running', 1, 'failed'],
    ['in-progress', 'running', 60, 'running'],
    ['archiving', 'running', 60, 'running'],
    [undefined, 'running', 2, 'running'],
    [undefined, 'running', 11, 'failed'],
    ['uploading', 'running', 2, 'running'],
    ['uploading', 'running', 11, 'failed'],
    ['draft', 'running', 11, 'failed'],
    ['signed', 'failed', 60, 'signed'],
    ['signed', 'withdrawn', 60, 'signed'],
    ['signed', 'rejected', 60, 'signed'],
    ['in-progress', 'withdrawn', 60, 'withdrawn'],
    ['error', 'withdrawn', 60, 'withdrawn'],
    ['withdrawn', 'signed', 60, 'signed'],
    ['signed', 'filed', 60, 'filed'],
  ])('%s after %s for %i minutes is %s', (status, current, minutes, expected) => {
    expect(nextSigningState(status, signing(current, minutes), NOW)).toBe(expected);
  });
  it('does not wait for ever when the start is not readable', () => {
    expect(nextSigningState(undefined, { ...signing('running', 1), startedAt: '' }, NOW)).toBe('failed');
  });
});

describe('a signed contract', () => {
  it('is filed as a new version in the private bucket', async () => {
    setup({ run: 'signed' });
    expect(await sync()).toBe('filed');
    expect(Object.fromEntries(state.files)).toEqual({ [SIGNED_PATH]: '%PDF-1.7 signed' });
    expect(doc('g2_signed')).toMatchObject({
      contractKey: 'c1', fullPath: SIGNED_PATH, priorVersionKey: 'g2', version: '3', authorName: 'DeepSign', authorKey: '', mimeType: 'application/pdf', size: 15,
      hash: expect.stringMatching(/^[0-9a-f]{64}$/), generated: GENERATED, tenants: ['bkg'], partyPersonKeys: ['anna'], isStrictlyConfidential: false,
    });
    expect(doc().signing.state).toBe('filed');
    // so that nothing replaces the signed file
    expect(doc('g2_signed').signing).toEqual(doc().signing);
    expect(contract()).toMatchObject({ state: 'active', signingDate: '20261226' });
    expect(contract().documents).toEqual([{ docKey: 'g2_signed', role: 'contract', title: 'Mandat Muster (unterschrieben)', docState: 'signed' }]);
    expect(defaultBucket.writes).toEqual([]);
  });
  it('gets the day in Switzerland as signing date', async () => {
    setup({ run: 'signed', runOver: { completionTime: at('2026-12-26T23:30:00Z') } });
    await sync();
    expect(contract()['signingDate']).toBe('20261227');
  });
  it('is filed once, with one task, when it is reported twice', async () => {
    setup({ run: 'signed' });
    expect([await sync(), await sync()]).toEqual(['filed', 'filed']);
    expect(contract().documents.filter(({ docState }) => docState === 'signed')).toHaveLength(1);
    expect(tasks()).toHaveLength(1);
  });
  it('is filed once, with one task, when both reports come at the same time', async () => {
    setup({ run: 'signed' });
    store.holdCommits(2);
    expect(await Promise.all([sync(), sync()])).toEqual(['filed', 'filed']);
    expect(store.retries).toBeGreaterThan(0);
    expect(signedFiles()).toEqual(['g2_signed']);
    expect(contract().documents).toHaveLength(1);
    expect(tasks()).toHaveLength(1);
  });
  it('gives the task to the user who sent it, and logs neither names nor addresses', async () => {
    setup({ run: 'signed' });
    await sync();
    expect(tasks()).toEqual([expect.objectContaining({
      tenants: ['bkg'], assignee: expect.objectContaining({ key: 'me', modelType: 'person' }), relatedKey: 'contract.c1', linkKey: 'contract.c1', notes: expect.stringContaining('Mandat Muster'),
    })]);
    expect(JSON.stringify(logged)).not.toMatch(/Muster|@example/);
  });
  it('stays filed when the task cannot be created', async () => {
    setup({ run: 'signed' });
    store.remove('users/u1');
    expect(await sync()).toBe('filed');
    expect(tasks()).toEqual([]);
  });
  it.each(['active', 'noticeGiven', 'ended'])('leaves a contract that is %s in its state', async (current) => {
    setup({ run: 'signed', contract: { state: current, signingDate: '20250101' } });
    expect(await sync()).toBe('filed');
    expect(contract()).toMatchObject({ state: current, signingDate: '20250101', documents: [{ docKey: 'g2_signed', docState: 'signed' }] });
  });
  it('is filed in an archived contract too', async () => {
    setup({ run: 'signed', contract: { isArchived: true } });
    expect(await sync()).toBe('filed');
  });
  it('is not shared with the members, also when the draft was', async () => {
    setup({ run: 'signed', contract: { documents: [{ docKey: 'g2', role: 'annex', title: 'x', docState: 'final', sharedWithMembers: true }] } });
    await sync();
    expect(contract().documents).toEqual([expect.objectContaining({ docKey: 'g2_signed', role: 'annex' })]);
    expect(contract().documents[0]).not.toHaveProperty('sharedWithMembers');
  });
  it('was an uploaded file: the new version has no template', async () => {
    setup({ run: 'signed' });
    const { generated: _generated, ...uploaded } = doc();
    void _generated;
    store.seed('contract-documents/g2', uploaded);
    expect(await sync()).toBe('filed');
    expect(doc('g2_signed')).not.toHaveProperty('generated');
  });
  it.each<State>(['failed', 'withdrawn', 'rejected'])('is filed all the same when the run already counted as %s', async (signing) => {
    setup({ run: 'signed', signing });
    expect(await sync()).toBe('filed');
    expect(contract().documents).toEqual([expect.objectContaining({ docKey: 'g2_signed' })]);
  });
  it('gets an entry of its own when a newer file has taken its place, for its own parties only', async () => {
    setup({ run: 'signed', signing: 'failed', listed: ['g3'], docOver: { partyPersonKeys: ['anna', 'former'] }, contract: { partyPersonKeys: ['anna', 'new'] } });
    expect(await sync()).toBe('filed');
    expect(contract().documents.map(({ docKey, docState }) => [docKey, docState])).toEqual([['g3', 'final'], ['g2_signed', 'signed']]);
    expect(doc('g2_signed')['partyPersonKeys']).toEqual(['anna']);
    expect(contract()).toMatchObject({ state: 'draft' });
    expect(contract()).not.toHaveProperty('signingDate');
  });
  it('adds nothing when it was filed by hand meanwhile', async () => {
    setup({ run: 'signed' });
    state.onSave = () => { store.seed('contract-documents/g2', { ...doc(), signing: { ...doc().signing, state: 'filed' } }); };
    expect(await sync()).toBe('filed');
    expect([signedFiles(), tasks(), state.files.size]).toEqual([[], [], 0]);
    expect(contract()).toMatchObject({ state: 'draft', documents: [{ docKey: 'g2' }] });
  });
  it('has the hash and the size of the stored content, also after two different downloads', async () => {
    setup({ run: 'signed' });
    // an attempt before stored the file, and got no further
    state.files.set(SIGNED_PATH, '%PDF-1.7 the first one');
    expect(await sync()).toBe('filed');
    const content = state.files.get(SIGNED_PATH) ?? '';
    expect(content).toBe('%PDF-1.7 the first one');
    expect(doc('g2_signed')).toMatchObject({ size: content.length, hash: createHash('sha256').update(content).digest('hex') });
  });
  it('takes the last signature that DeepSign names when the report has no time', async () => {
    setup({ run: 'signed', runOver: { completionTime: null, signees: [] } });
    deepSign.signedTimes = ['2026-11-02T10:00:00Z', '2026-11-05T10:00:00Z', 'x'];
    deepSign.status = 'signed';
    await sync();
    expect(contract()['signingDate']).toBe('20261105');
  });
  it('takes today when nobody knows the day, and logs it', async () => {
    setup({ run: 'signed', runOver: { signees: [] } });
    const { completionTime: _time, ...rest } = run();
    void _time;
    store.seed('esignList/e1', rest);
    await sync();
    expect(contract()['signingDate']).toBe(zurichStoreDate(new Date()));
    expect(JSON.stringify(logged)).toContain('today');
  });
  it.each<[string, () => void]>([
    ['does not know the document any more', () => { deepSign.status = '404'; }],
    ['names no file any more', () => { deepSign.url = undefined; }],
    ['has deleted the file', () => { deepSign.onDownload = () => { throw Object.assign(new Error('410'), { isAxiosError: true, response: { status: 410 } }); }; }],
  ])('says so when DeepSign %s', async (_what, prepare) => {
    setup({ run: 'signed', signing: 'signed' });
    prepare();
    expect(await manage('retry')).toEqual({ state: 'signed', hint: 'file-gone' });
  });
  it('does not say so when DeepSign only gives no answer', async () => {
    setup({ run: 'signed', signing: 'signed' });
    deepSign.onDownload = NO_ANSWER;
    expect(await manage('retry')).toEqual({ state: 'signed' });
  });

  it.each<[string, () => void]>([
    ['the download fails', () => { deepSign.onDownload = NO_ANSWER; }],
    ['DeepSign names no file', () => { deepSign.url = undefined; }],
    ['the link is not a safe one', () => { deepSign.url = 'http://files.deepsign.test/signed'; }],
    ['the file is not a PDF', () => { deepSign.content = '<html>'; }],
    ['the bucket does not answer', () => { state.onSave = () => { throw new Error('bucket'); }; }],
  ])('is not filed yet when %s, and can be filed again', async (_what, prepare) => {
    setup({ run: 'signed' });
    prepare();
    expect(await sync()).toBe('signed');
    expect(doc().signing.state).toBe('signed');
    expect([signedFiles(), tasks(), contract()['state']]).toEqual([[], [], 'draft']);
    Object.assign(deepSign, { onDownload: undefined, url: 'https://files.deepsign.test/signed', content: '%PDF-1.7 signed' });
    state.onSave = undefined;
    expect(await manage('retry')).toEqual({ state: 'filed' });
  });
  it('limits the time and the size of the download', async () => {
    setup({ run: 'signed' });
    await sync();
    expect(deepSign.configs.every(({ timeout }) => Number(timeout) > 0)).toBe(true);
    expect(deepSign.configs.at(-1)).toMatchObject({ maxContentLength: 40 * 1024 * 1024 });
  });
  it('waits when its contract was deleted, without an error', async () => {
    setup({ run: 'signed', contract: null });
    expect(await sync()).toBe('signed');
    expect([doc().signing.state, state.files.size, tasks()]).toEqual(['signed', 0, []]);
    expect(logged.length).toBeGreaterThan(0);
  });
  it('is not filed in a contract of another tenant', async () => {
    setup({ run: 'signed', contract: { tenants: ['other'] } });
    expect(await sync()).toBe('signed');
    expect(state.files.size).toBe(0);
  });
});

describe('a run that is not signed', () => {
  it.each<[string, State]>([['rejected', 'rejected'], ['withdrawn', 'withdrawn']])('is %s when DeepSign says so', async (status, expected) => {
    setup();
    deepSign.status = status;
    expect(await sync(true)).toBe(expected);
    expect([doc().signing.state, run()['documentStatus']]).toEqual([expected, status]);
    expect(contract()).toMatchObject({ state: 'draft', documents: [{ docKey: 'g2' }] });
  });
  it('is filed when DeepSign says that all have signed', async () => {
    setup();
    Object.assign(deepSign, { status: 'signed', completionTime: '2026-12-20T10:00:00Z' });
    expect(await sync(true)).toBe('filed');
    expect(run()['documentStatus']).toBe('signed');
    expect(contract()['signingDate']).toBe('20261220');
  });
  it('stays open for a state that is not known, which is logged', async () => {
    setup();
    deepSign.status = 'archiving';
    expect(await sync(true)).toBe('running');
    expect([doc().signing.state, run()['documentStatus']]).toEqual(['running', 'in-progress']);
    expect(JSON.stringify(logged)).toContain('archiving');
  });
  it('stays open when DeepSign does not know it although it was sent', async () => {
    setup();
    deepSign.status = '404';
    expect(await sync(true)).toBe('running');
  });
  it('has failed when it was never recorded, after ten minutes', async () => {
    setup({ run: null, minutes: 2 });
    expect(await sync()).toBe('running');
    setup({ run: null, minutes: 11 });
    expect(await sync()).toBe('failed');
    expect(doc().signing.state).toBe('failed');
  });
  it('has failed after an error, without asking DeepSign', async () => {
    setup({ run: 'error', minutes: 1 });
    expect(await sync(true)).toBe('failed');
    expect(deepSign.asked).toEqual([]);
  });
  it.each(['uploading', 'draft'])('has failed when it is still %s after ten minutes', async (status) => {
    setup({ run: status, minutes: 2, runOver: { deepsignDocumentId: '' } });
    expect(await sync(true)).toBe('running');
    setup({ run: status, minutes: 11, runOver: { deepsignDocumentId: '' } });
    expect(await sync(true)).toBe('failed');
    expect(run()['documentStatus']).toBe('error');
  });
  it('is still open after ten minutes when DeepSign says that it is in progress', async () => {
    setup({ run: 'draft', minutes: 11 });
    expect(await sync(true)).toBe('running');
    expect(run()['documentStatus']).toBe('in-progress');
  });
  it('is removed from DeepSign when it was never started there', async () => {
    setup({ run: 'draft', minutes: 11 });
    deepSign.status = 'draft';
    expect(await sync(true)).toBe('failed');
    expect([deepSign.withdrawn.length, deepSign.deleted.length]).toEqual([0, 1]);
  });
  it('does not count when it only names the file', async () => {
    setup({ run: 'signed', esignId: 'other', minutes: 2 });
    expect(await sync()).toBe('running');
    await onContractRunChanged('e1', { sourceRef: 'contract-document.g2', documentStatus: 'signed' });
    expect([doc().signing.state, signedFiles()]).toEqual(['running', []]);
  });
  it('does not count when the run belongs to another file', async () => {
    setup({ run: 'signed', minutes: 2, runOver: { sourceRef: 'contract-document.g7' } });
    expect(await sync(true)).toBe('running');
    expect([signedFiles(), deepSign.asked]).toEqual([[], []]);
  });
  it('leaves a new run alone that was started while DeepSign was asked about the old one', async () => {
    setup();
    deepSign.status = 'rejected';
    const signing = { esignId: 'e2', state: 'running', startedAt: minutesAgo(0), startedBy: 'u1' };
    deepSign.onStatus = () => { store.seed('contract-documents/g2', { ...doc(), signing }); };
    await sync(true);
    expect(doc().signing).toEqual(signing);
  });
  it('stays as it is when DeepSign gives no answer', async () => {
    setup();
    deepSign.onStatus = NO_ANSWER;
    await expect(sync(true)).rejects.toThrow();
    expect(doc().signing.state).toBe('running');
  });
});

describe('a run that DeepSign says nothing about', () => {
  const DAY = 24 * 60;
  it.each<[string, number, State]>([
    ['400', 34, 'running'], ['400', 35, 'failed'], ['410', 35, 'failed'], ['404', 34, 'running'], ['404', 35, 'failed'], ['archiving', 34, 'running'], ['archiving', 35, 'failed'],
    ['in-progress', 40, 'running'],
  ])('is %s after %i days: %s', async (status, days, expected) => {
    setup({ minutes: days * DAY + 1 });
    deepSign.status = status;
    expect(await sync(true)).toBe(expected);
    expect([doc().signing.state, run()['documentStatus']]).toEqual([expected, 'in-progress']);
  });
  it.each(['401', '403', '408', '429', '500'])('is not over after 35 days when the answer is only %s', async (status) => {
    setup({ minutes: 35 * DAY + 1 });
    deepSign.status = status;
    await expect(sync(true)).rejects.toThrow();
    expect(doc().signing.state).toBe('running');
  });
  it('is still filed when a late signature is reported', async () => {
    setup({ minutes: 35 * DAY + 1 });
    deepSign.status = '400';
    await sync(true);
    deepSign.status = 'signed';
    store.seed('esignList/e1', { ...run(), documentStatus: 'signed', signees: SIGNEES, completionTime: at('2026-12-26T21:30:05Z') });
    await onContractRunChanged('e1', { sourceRef: 'contract-document.g2', documentStatus: 'signed' });
    expect(doc().signing.state).toBe('filed');
  });
  it.each(['400', '500', '401', 'archiving'])('can be withdrawn all the same (%s)', async (status) => {
    setup();
    deepSign.status = status;
    expect(await manage('withdraw')).toEqual({ state: 'withdrawn' });
    expect(deepSign.withdrawn).toHaveLength(1);
    expect(run()['documentStatus']).toBe('withdrawn');
  });
  it.each([['400', 'not-withdrawn'], ['archiving', 'not-withdrawn'], ['500', 'no-answer']])('stays open when it is %s and the withdrawal is refused, until day 35', async (status, reason) => {
    setup({ minutes: 34 * DAY });
    deepSign.status = status;
    deepSign.onWithdraw = () => { throw Object.assign(new Error('409'), { isAxiosError: true, response: { status: 409 } }); };
    await expect(manage('withdraw')).rejects.toMatchObject({ details: { reason } });
    expect([doc().signing.state, run()['documentStatus']]).toEqual(['running', 'in-progress']);
    if (status === '500') return;
    setup({ minutes: 35 * DAY + 1 });
    expect(await manage('withdraw')).toEqual({ state: 'failed' });
    expect(run()['documentStatus']).toBe('in-progress');
  });
  it.each([['archiving', 'in-progress'], ['404', 'in-progress'], ['400', 'in-progress'], ['in-progress', 'uploading']])('says that the state is not known (%s, %s)', async (status, documentStatus) => {
    setup({ run: documentStatus, minutes: 2, ...(documentStatus === 'uploading' && { runOver: { deepsignDocumentId: '' } }) });
    deepSign.status = status;
    expect(await manage('check')).toEqual({ state: 'running', hint: 'state-unknown' });
  });
  it('says nothing more when it is in progress', async () => {
    setup();
    expect(await manage('check')).toEqual({ state: 'running' });
  });
});

describe('a run with an unclear start', () => {
  const UNCLEAR = { runOver: { errorMessage: 'send-unclear' }, minutes: 2 };
  it.each([['draft', 1], ['404', 0]])('has failed when it is %s at DeepSign', async (status, deleted) => {
    setup(UNCLEAR);
    deepSign.status = status;
    expect(await sync(true)).toBe('failed');
    expect(run()).toMatchObject({ documentStatus: 'error', errorMessage: 'send-failed' });
    expect(deepSign.deleted).toHaveLength(deleted);
  });
  it('stays unclear while the draft could not be removed, but not for ever', async () => {
    setup(UNCLEAR);
    Object.assign(deepSign, { status: 'draft', onDelete: NO_ANSWER });
    expect(await manage('check')).toEqual({ state: 'running', isUnclear: true });
    setup({ ...UNCLEAR, minutes: 11 });
    expect(await manage('check')).toEqual({ state: 'failed' });
  });
  it('is clear when it is in progress', async () => {
    setup(UNCLEAR);
    expect(await manage('check')).toEqual({ state: 'running' });
    expect(run()).toMatchObject({ documentStatus: 'in-progress', errorMessage: '' });
  });
  it('is filed when it is signed', async () => {
    setup(UNCLEAR);
    deepSign.status = 'signed';
    expect(await manage('check')).toEqual({ state: 'filed' });
  });
  it('is not decided without asking', async () => {
    setup({ ...UNCLEAR, minutes: 60 });
    expect(await sync()).toBe('running');
  });
});

describe('manageContractSigning', () => {
  it('withdraws a run at DeepSign first', async () => {
    setup();
    expect(await manage('withdraw')).toEqual({ state: 'withdrawn' });
    expect(deepSign.withdrawn).toHaveLength(1);
    expect([doc().signing.state, run()['documentStatus']]).toEqual(['withdrawn', 'withdrawn']);
  });
  it('files a contract that is already signed instead of withdrawing it', async () => {
    setup();
    deepSign.status = 'signed';
    expect(await manage('withdraw')).toEqual({ state: 'filed' });
    expect([deepSign.withdrawn, deepSign.deleted]).toEqual([[], []]);
  });
  it('files it too when the last signature comes in between, and never deletes the signed file', async () => {
    setup();
    deepSign.onWithdraw = () => { deepSign.status = 'signed'; throw Object.assign(new Error('409'), { isAxiosError: true, response: { status: 409 } }); };
    expect(await manage('withdraw')).toEqual({ state: 'filed' });
    expect(deepSign.deleted).toEqual([]);
  });
  it('stays open when the withdrawal is not confirmed', async () => {
    setup();
    deepSign.onWithdraw = NO_ANSWER;
    await expect(manage('withdraw')).rejects.toMatchObject({ code: 'internal', details: { reason: 'not-withdrawn' } });
    expect(doc().signing.state).toBe('running');
  });
  it.each(['uploading', 'draft', null])('withdraws a run without a document at DeepSign (%s)', async (status) => {
    setup({ run: status, minutes: 2, runOver: { deepsignDocumentId: '' } });
    expect(await manage('withdraw')).toEqual({ state: 'withdrawn' });
    expect(deepSign.asked).toEqual([]);
  });
  it('withdraws a run that DeepSign does not know', async () => {
    setup();
    deepSign.status = '404';
    expect(await manage('withdraw')).toEqual({ state: 'withdrawn' });
    expect(deepSign.withdrawn).toEqual([]);
  });
  it('says when DeepSign gives no answer', async () => {
    setup();
    deepSign.onStatus = NO_ANSWER;
    await expect(manage('check')).rejects.toMatchObject({ code: 'unavailable', details: { reason: 'no-answer' } });
  });
  it.each<SigningAction>(['check', 'withdraw', 'retry'])('changes nothing on %s once the contract is filed', async (action) => {
    setup({ run: 'signed' });
    await sync();
    const files = store.ids('contract-documents');
    expect(await manage(action)).toEqual({ state: 'filed' });
    expect([store.ids('contract-documents'), deepSign.withdrawn]).toEqual([files, []]);
  });
  it.each<Record<string, boolean>>([{}, { privileged: true }, { contentAdmin: true }])('refuses a user with the roles %o', async (roles) => {
    setup({ roles });
    await expect(manage('check')).rejects.toMatchObject({ code: 'permission-denied' });
    expect(deepSign.asked).toEqual([]);
  });
  it('refuses a contract of another tenant, and a file of another contract', async () => {
    setup({ contract: { tenants: ['other'] } });
    await expect(manage('withdraw')).rejects.toMatchObject({ code: 'not-found' });
    setup({ docOver: { contractKey: 'c2' } });
    await expect(manage('withdraw')).rejects.toMatchObject({ code: 'not-found' });
    await expect(manage('withdraw', { docKey: 'g9' })).rejects.toMatchObject({ code: 'not-found' });
    expect(deepSign.withdrawn).toEqual([]);
  });
  it('refuses a wrong action or key', async () => {
    setup();
    await expect(manage('delete' as SigningAction)).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(manage('check', { docKey: 'a/b' })).rejects.toMatchObject({ code: 'invalid-argument' });
  });
  it('has time for all calls to DeepSign', async () => {
    setup();
    Object.assign(deepSign, { onWithdraw: () => { deepSign.status = 'signed'; NO_ANSWER(); } });
    await manage('withdraw');
    const all = deepSign.configs.reduce((sum, { timeout }) => sum + (timeout ?? Infinity), 0);
    const { timeoutSeconds } = (manageContractSigning as unknown as { __endpoint: { timeoutSeconds: number } }).__endpoint;
    expect(all).toBeLessThan(timeoutSeconds * 1000);
  });
});

describe('contractSigningCheck', () => {
  const seedRun = (n: number, signing: State = 'running') => {
    store.seed(`contracts/k${n}`, { name: 'x', state: 'draft', tenants: ['bkg'], documents: [{ docKey: `k${n}`, role: 'contract', title: 'x', docState: 'final' }] });
    store.seed(`contract-documents/k${n}`, { contractKey: `k${n}`, tenants: ['bkg'], signing: { esignId: `r${n}`, state: signing, startedAt: minutesAgo(60), startedBy: 'u1' } });
    store.seed(`esignList/r${n}`, { tenantId: 'bkg', sourceRef: `contract-document.k${n}`, documentStatus: signing === 'signed' ? 'signed' : 'in-progress', deepsignDocumentId: `d${n}`, signees: [] });
  };
  const stateOf = (n: number) => doc(`k${n}`).signing.state;

  it('asks for open runs and files signed ones; the others are left alone', async () => {
    seedRun(1);
    seedRun(2, 'signed');
    seedRun(3, 'failed');
    Object.assign(deepSign, { status: 'rejected', onDownload: NO_ANSWER });
    await runContractSigningCheck();
    expect([stateOf(1), stateOf(2), stateOf(3)]).toEqual(['rejected', 'signed', 'failed']);
    deepSign.onDownload = undefined;
    await runContractSigningCheck();
    expect(stateOf(2)).toBe('filed');
    expect(deepSign.asked).not.toContain('d3');
  });
  it('goes on after a failure', async () => {
    [1, 2, 3].forEach((n) => seedRun(n));
    deepSign.status = 'rejected';
    deepSign.onStatus = () => { if (deepSign.asked.at(-1) === 'd1') NO_ANSWER(); };
    await runContractSigningCheck();
    expect([1, 2, 3].map(stateOf)).toEqual(['running', 'rejected', 'rejected']);
  });
  it('takes at most fifty', async () => {
    for (let n = 1; n <= 55; n++) seedRun(n);
    await runContractSigningCheck();
    expect(deepSign.asked).toHaveLength(50);
  });
  it('gets to every open run within a few days, and starts elsewhere each day', async () => {
    for (let n = 1; n <= 120; n++) seedRun(n);
    const first = new Set<string>();
    const now = Date.now();
    vi.useFakeTimers({ now, toFake: ['Date'] });
    for (let day = 0; day < 4; day++) {
      vi.setSystemTime(now + day * 86_400_000);
      const before = deepSign.asked.length;
      await runContractSigningCheck();
      first.add(deepSign.asked[before]);
    }
    vi.useRealTimers();
    expect(first.size).toBe(4);
    expect(new Set(deepSign.asked).size).toBe(120);
  });
  it('does not count the files of deleted contracts', async () => {
    for (let n = 1; n <= 110; n++) seedRun(n);
    for (let n = 1; n <= 60; n++) store.remove(`contracts/k${n}`);
    await runContractSigningCheck();
    expect(new Set(deepSign.asked).size).toBe(50);
    expect(deepSign.asked).not.toContain('d1');
  });
  it('starts no new one when its time is over', async () => {
    [1, 2, 3].forEach((n) => seedRun(n));
    const start = Date.now();
    deepSign.onStatus = () => { vi.spyOn(Date, 'now').mockReturnValue(start + 60_000); };
    await runContractSigningCheck();
    vi.restoreAllMocks();
    expect(deepSign.asked).toHaveLength(1);
  });
});

describe('esignArchiveSigned', () => {
  const change = (before: string, after: Record<string, unknown>) => (esignArchiveSigned as unknown as { run: (event: object) => Promise<void> })
    .run({ params: { esignId: 'e1' }, data: { before: { data: () => ({ ...after, documentStatus: before }) }, after: { data: () => after } } });

  it('files a contract run, never in the default bucket', async () => {
    setup({ run: 'signed' });
    await change('in-progress', run());
    expect(doc().signing.state).toBe('filed');
    expect([defaultBucket.writes, run()['signedPdfPath']]).toEqual([[], undefined]);
  });
  it.each<[string, State]>([['rejected', 'rejected'], ['withdrawn', 'withdrawn'], ['error', 'failed']])('passes on that a contract run is %s', async (status, expected) => {
    setup({ run: status });
    await change('in-progress', run());
    expect(doc().signing.state).toBe(expected);
    expect(deepSign.asked).toEqual([]);
  });
  it('does nothing for a contract run whose state is the same or still open', async () => {
    setup({ run: 'signed' });
    await change('signed', run());
    await change('draft', { ...run(), documentStatus: 'in-progress' });
    expect(doc().signing.state).toBe('running');
  });
  it('never throws for a contract run', async () => {
    setup({ run: 'signed', contract: null });
    await expect(change('in-progress', run())).resolves.toBeUndefined();
    store.remove('contract-documents/g2');
    await expect(change('in-progress', run())).resolves.toBeUndefined();
    await expect(change('in-progress', { ...run(), sourceRef: 'contract-document.' })).resolves.toBeUndefined();
  });

  describe('for runs of other kinds', () => {
    const MINUTES = { tenantId: 'bkg', sourceRef: 'meeting.m1', documentStatus: 'signed', deepsignDocumentId: 'd1' };
    beforeEach(() => {
      store.seed('esignList/e1', MINUTES);
      store.seed('meetings/m1', { tenants: ['bkg'], state: 'draft' });
    });
    it('archives in the default bucket and approves the meeting', async () => {
      await change('in-progress', MINUTES);
      expect(defaultBucket.writes).toEqual(['tenants/bkg/esign/e1/signed.pdf']);
      expect(run()['signedPdfPath']).toBe('tenants/bkg/esign/e1/signed.pdf');
      expect(store.dump('meetings/m1')).toMatchObject({ state: 'approved' });
      expect([state.files.size, tasks()]).toEqual([0, []]);
    });
    it.each(['approval.a1', undefined])('archives a run with the source %s', async (sourceRef) => {
      await change('in-progress', { ...MINUTES, sourceRef });
      expect(defaultBucket.writes).toHaveLength(1);
      expect(store.dump('meetings/m1')).toMatchObject({ state: 'draft' });
    });
    it.each(['rejected', 'withdrawn', 'error'])('does nothing when it is %s', async (status) => {
      await change('in-progress', { ...MINUTES, documentStatus: status });
      expect([defaultBucket.writes, deepSign.asked, store.dump('meetings/m1')?.['state']]).toEqual([[], [], 'draft']);
    });
    it('does nothing the second time', async () => {
      await change('signed', MINUTES);
      await change('in-progress', { ...MINUTES, signedPdfPath: 'x' });
      expect(defaultBucket.writes).toEqual([]);
    });
  });
});
