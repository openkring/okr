import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@angular/core')>();
  return { ...actual, inject: vi.fn(() => ({ useEmulators: false })) };
});
vi.mock('@okr/shared-config', () => ({ ENV: {}, activeFirebaseApp: vi.fn(() => ({})) }));
const callable = vi.fn();
vi.mock('firebase/functions', () => ({
  getFunctions: vi.fn(() => ({})),
  connectFunctionsEmulator: vi.fn(),
  httpsCallable: vi.fn(() => callable),
}));

import { FirebaseError } from 'firebase/app';
import { UhuRequestModel } from '@okr/shared-models';

import { sendRefusalOf, UhuCallablesService } from './uhu-callables.service';

describe('sendRefusalOf', () => {
  it('turns a failed-precondition refusal into { error: code }', () => {
    for (const code of ['self', 'paused', 'otherTenant', 'tooManyOpen', 'helperFull']) {
      expect(sendRefusalOf(new FirebaseError('functions/failed-precondition', code))).toEqual({ error: code });
    }
  });
  it('leaves every other error alone', () => {
    expect(sendRefusalOf(new FirebaseError('functions/permission-denied', 'x'))).toBeUndefined();
    expect(sendRefusalOf(new FirebaseError('functions/internal', 'tooManyOpen'))).toBeUndefined();
    expect(sendRefusalOf(new Error('network'))).toBeUndefined();
    expect(sendRefusalOf(undefined)).toBeUndefined();
  });
});

describe('UhuCallablesService.sendRequest', () => {
  let service: UhuCallablesService;
  beforeEach(() => {
    callable.mockReset();
    service = new UhuCallablesService();
  });

  it('returns the key of a sent request', async () => {
    callable.mockResolvedValue({ data: { key: 'r1' } });
    expect(await service.sendRequest(new UhuRequestModel())).toEqual({ key: 'r1' });
  });

  it('returns { error } for a refusal, so the store shows the specific toast', async () => {
    callable.mockRejectedValue(new FirebaseError('functions/failed-precondition', 'tooManyOpen'));
    expect(await service.sendRequest(new UhuRequestModel())).toEqual({ error: 'tooManyOpen' });
  });

  it('rethrows any other error', async () => {
    const denied = new FirebaseError('functions/permission-denied', 'UHU is not enabled for this club.');
    callable.mockRejectedValue(denied);
    await expect(service.sendRequest(new UhuRequestModel())).rejects.toBe(denied);
  });
});

describe('UhuCallablesService library entries', () => {
  let service: UhuCallablesService;
  beforeEach(() => {
    callable.mockReset();
    service = new UhuCallablesService();
  });

  it('thankEntry, rateEntry and getEntryState call the entry functions', async () => {
    const { httpsCallable } = await import('firebase/functions');
    callable.mockResolvedValue({ data: { ok: true } });
    expect(await service.thankEntry('e1', 'danke')).toEqual({ ok: true });
    expect(await service.rateEntry('e1', 5, 'gut')).toEqual({ ok: true });
    expect(callable).toHaveBeenNthCalledWith(1, { key: 'e1', note: 'danke' });
    expect(callable).toHaveBeenNthCalledWith(2, { key: 'e1', stars: 5, text: 'gut' });
    callable.mockResolvedValue({ data: { isRated: true, isThanked: false } });
    expect(await service.getEntryState('e1')).toEqual({ isRated: true, isThanked: false });
    const names = vi.mocked(httpsCallable).mock.calls.map((c) => c[1]).slice(-3);
    expect(names).toEqual(['thankUhuEntry', 'rateUhuEntry', 'getUhuEntryState']);
  });
});

describe('UhuCallablesService review and moderator callables', () => {
  let service: UhuCallablesService;
  beforeEach(() => {
    callable.mockReset();
    service = new UhuCallablesService();
  });

  it('reviewEntry, setModerator, setHelperPartner and listModerators call their functions with the payloads', async () => {
    const { httpsCallable } = await import('firebase/functions');
    callable.mockResolvedValue({ data: { ok: true } });
    expect(await service.reviewEntry({ key: 'e1', action: 'reject', note: 'bitte kürzen' })).toEqual({ ok: true });
    expect(await service.setModerator('p1', true)).toEqual({ ok: true });
    expect(await service.setHelperPartner('h1', '')).toEqual({ ok: true });
    callable.mockResolvedValue({ data: { moderators: [{ personKey: 'p1', name: 'Anna', tenantId: 'scs' }] } });
    expect(await service.listModerators()).toEqual([{ personKey: 'p1', name: 'Anna', tenantId: 'scs' }]);
    expect(callable).toHaveBeenNthCalledWith(1, { key: 'e1', action: 'reject', note: 'bitte kürzen' });
    expect(callable).toHaveBeenNthCalledWith(2, { personKey: 'p1', on: true });
    expect(callable).toHaveBeenNthCalledWith(3, { helperKey: 'h1', partnerKey: '' });
    const names = vi.mocked(httpsCallable).mock.calls.map((c) => c[1]).slice(-4);
    expect(names).toEqual(['reviewUhuEntry', 'setUhuModerator', 'setUhuHelperPartner', 'listUhuModerators']);
  });
});

describe('UhuCallablesService video and partner callables', () => {
  let service: UhuCallablesService;
  const upload = { path: 'uhu/library/e1/x.mp4', uploadUrl: 'https://gcs.example/put', contentType: 'video/mp4', maxBytes: 1000 };

  class FakeXhr {
    public static last: FakeXhr;
    public static status = 200;
    public headers: Record<string, string> = {};
    public method = '';
    public url = '';
    public status = FakeXhr.status;
    public onload: () => void = () => undefined;
    public onerror: () => void = () => undefined;
    public onabort: () => void = () => undefined;
    constructor() { FakeXhr.last = this; }
    public open(method: string, url: string) { this.method = method; this.url = url; }
    public setRequestHeader(k: string, v: string) { this.headers[k] = v; }
    public send() { queueMicrotask(() => this.onload()); }
  }

  beforeEach(() => {
    callable.mockReset();
    FakeXhr.status = 200;
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    service = new UhuCallablesService();
  });

  it('uploadEntryVideo PUTs with both signed headers and resolves the path', async () => {
    callable.mockResolvedValue({ data: upload });
    const file = new File(['abc'], 'clip.mp4', { type: 'video/mp4' });
    expect(await service.uploadEntryVideo('e1', file)).toBe(upload.path);
    expect(callable).toHaveBeenCalledWith({ key: 'e1', fileName: 'clip.mp4', size: 3 });
    expect(FakeXhr.last.method).toBe('PUT');
    expect(FakeXhr.last.url).toBe(upload.uploadUrl);
    expect(FakeXhr.last.headers).toEqual({ 'Content-Type': 'video/mp4', 'x-goog-content-length-range': '0,1000', 'x-goog-if-generation-match': '0' });
  });

  it('rejects on a non-2xx PUT', async () => {
    callable.mockResolvedValue({ data: upload });
    FakeXhr.status = 403;
    await expect(service.uploadEntryVideo('e1', new File(['abc'], 'clip.mp4'))).rejects.toMatchObject({ status: 403 });
  });

  it('listPartners returns the list; signEntryVideo returns the playback', async () => {
    callable.mockResolvedValue({ data: { partners: [{ partnerKey: 'p1', name: 'Pro Senectute' }] } });
    expect(await service.listPartners()).toEqual([{ partnerKey: 'p1', name: 'Pro Senectute' }]);
    callable.mockResolvedValue({ data: { posterUrl: 'p', url: 'u', expires: 1 } });
    expect(await service.signEntryVideo('e1')).toEqual({ posterUrl: 'p', url: 'u', expires: 1 });
    expect(callable).toHaveBeenLastCalledWith({ key: 'e1' });
  });
});
