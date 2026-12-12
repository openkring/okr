import { describe, expect, it, vi } from 'vitest';
import { Timestamp } from 'firebase-admin/firestore';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import type { ExternalDocModel } from '@okr/shared-models';
import { ingest } from '../_webhooks/ingest';
import { findClient, WEBHOOK_SECRETS } from '../_webhooks/clients';
import { WEBHOOK_HANDLERS } from '../_webhooks/handlers';
import type { IngestDeps, StoredWebhookEvent, WebhookRequest } from '../_webhooks/types';
import { channelToken } from './signing';
import { extdocSigningKey } from './secrets';
import { gdriveClient, makeGdriveHandler, type GdriveEvent, type GdriveWebhookDeps } from './gdrive-webhook';
import { makeRef, NOW, SIGNING_KEY } from './external-doc.fakes';

vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

function driveRequest(headers: Record<string, string>, body: Buffer | undefined = Buffer.alloc(0)): WebhookRequest {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { method: 'POST', rawBody: body, query: {}, header: (name) => lower[name.toLowerCase()] };
}

const headersFor = (channelId: string, state: string, messageNumber = '7', token = channelToken(channelId, SIGNING_KEY)) => ({
  'X-Goog-Channel-ID': channelId,
  'X-Goog-Channel-Token': token,
  'X-Goog-Resource-ID': 'res-1',
  'X-Goog-Resource-State': state,
  'X-Goog-Message-Number': messageNumber,
  'X-Goog-Changed': 'content',
});

function ingestDeps() {
  const rows = new Map<string, StoredWebhookEvent>();
  const deps: IngestDeps = {
    writeEvent: async (id, event) => {
      if (rows.has(id)) return 'duplicate';
      rows.set(id, event);
      return 'created';
    },
    secretValue: () => SIGNING_KEY,
    now: () => NOW,
  };
  return { deps, rows };
}

function storedEvent(payload: GdriveEvent): StoredWebhookEvent {
  return {
    clientId: 'gdrive', type: 'gdrive', tenants: [], receivedAt: Timestamp.fromMillis(NOW), payload, state: 'received',
    expiresAt: Timestamp.fromMillis(NOW + 1),
  };
}

const event = (state: string, patch: Partial<GdriveEvent> = {}): GdriveEvent => ({
  channelId: 'channel-1', resourceId: 'res-1', state, messageNumber: '7', changed: 'content', ...patch,
});

function handlerWith(refs: ExternalDocModel[], nowMs = NOW) {
  const byKey = new Map(refs.map((r) => [r.okey, r]));
  const updates: { key: string; patch: Partial<ExternalDocModel> }[] = [];
  const deps: GdriveWebhookDeps = {
    now: () => nowMs,
    findRefByChannel: async (id) => [...byKey.values()].find((r) => r.watchChannelId === id),
    updateRef: async (key, patch) => {
      updates.push({ key, patch });
      const r = byKey.get(key);
      if (r) Object.assign(r, patch);
    },
  };
  return { handler: makeGdriveHandler(deps), updates, deps };
}

describe('gdriveClient', () => {
  it('is registered on the shared receiver with the signing key, record-resolved tenant', () => {
    expect(findClient('gdrive')).toBe(gdriveClient);
    expect(WEBHOOK_HANDLERS['gdrive']).toBeDefined();
    expect(gdriveClient.auth.kind).toBe('record-token');
    expect(gdriveClient.auth.secret).toBe(extdocSigningKey);
    expect(WEBHOOK_SECRETS).toContain(extdocSigningKey);
    expect(gdriveClient.tenant).toEqual({ resolve: 'record' });
  });

  it('split reads the X-Goog headers; the body is empty', () => {
    const req = driveRequest(headersFor('channel-1', 'update'));
    expect(gdriveClient.split(Buffer.alloc(0), req)).toEqual([event('update')]);
  });

  it('split works without a body at all', () => {
    const req = driveRequest(headersFor('channel-1', 'sync', '1'), undefined);
    expect(gdriveClient.split(undefined as unknown as Buffer, req)).toEqual([event('sync', { messageNumber: '1' })]);
  });

  it('a notification without a message number is acknowledged and nothing is stored', async () => {
    const { 'X-Goog-Message-Number': _drop, ...noNumber } = headersFor('channel-1', 'update');
    void _drop;
    expect(gdriveClient.split(Buffer.alloc(0), driveRequest(noNumber))).toEqual([]);
    const { deps, rows } = ingestDeps();
    expect((await ingest(gdriveClient, driveRequest(noNumber), deps)).status).toBe(200);
    expect(rows.size).toBe(0);
  });

  it('dedupeKey is channel id and message number', () => {
    const req = driveRequest(headersFor('channel-1', 'update'));
    expect(gdriveClient.dedupeKey(event('update'), req)).toBe('channel-1:7');
  });

  it('accepts a notification whose token was made for its channel id', async () => {
    const { deps, rows } = ingestDeps();
    const res = await ingest(gdriveClient, driveRequest(headersFor('channel-1', 'update')), deps);
    expect(res.status).toBe(200);
    expect([...rows.values()].map((r) => r.payload)).toEqual([event('update')]);
  });

  it('refuses (401) a token made for another channel id and writes nothing', async () => {
    const { deps, rows } = ingestDeps();
    const spoofed = headersFor('channel-1', 'update', '7', channelToken('channel-2', SIGNING_KEY));
    expect((await ingest(gdriveClient, driveRequest(spoofed), deps)).status).toBe(401);
    expect(rows.size).toBe(0);
  });

  it('refuses (401) a guessed channel id without a token, and an unset secret', async () => {
    const { deps, rows } = ingestDeps();
    const { 'X-Goog-Channel-Token': _drop, ...noToken } = headersFor('channel-1', 'update');
    void _drop;
    expect((await ingest(gdriveClient, driveRequest(noToken), deps)).status).toBe(401);
    expect((await ingest(gdriveClient, driveRequest(headersFor('channel-1', 'update')), { ...deps, secretValue: () => '' })).status).toBe(401);
    expect(rows.size).toBe(0);
  });
});

describe('gdriveHandler', () => {
  const live = () => makeRef('ref1', { watchChannelId: 'channel-1', watchResourceId: 'res-1', pendingChangeAt: '' });

  it('acknowledges a notification of an unknown channel without any write', async () => {
    const { handler, updates } = handlerWith([live()]);
    expect(await handler(storedEvent(event('update', { channelId: 'channel-x' })), 'e1')).toEqual({ state: 'ignored' });
    expect(updates).toEqual([]);
  });

  it('ignores the sync message', async () => {
    const { handler, updates } = handlerWith([live()]);
    expect(await handler(storedEvent(event('sync')), 'e1')).toEqual({ state: 'ignored' });
    expect(updates).toEqual([]);
  });

  it('update sets pendingChangeAt to now and clears upstreamGone', async () => {
    const ref = live();
    const { handler, updates } = handlerWith([ref]);
    expect(await handler(storedEvent(event('update')), 'e1')).toEqual({ state: 'handled', tenantId: 'scs' });
    expect(updates).toEqual([{ key: 'ref1', patch: { pendingChangeAt: zurichStoreDateTime(new Date(NOW)), upstreamGone: false } }]);
  });

  it.each(['change', 'untrash'])('%s counts as a change', async (state) => {
    const ref = live();
    const { handler } = handlerWith([ref]);
    expect((await handler(storedEvent(event(state)), 'e1')).state).toBe('handled');
    expect(ref.pendingChangeAt).toBe(zurichStoreDateTime(new Date(NOW)));
  });

  it('a second update while a change is pending moves pendingChangeAt forward (the quiet period restarts)', async () => {
    const ref = live();
    await handlerWith([ref], NOW).handler(storedEvent(event('update')), 'e1');
    const first = ref.pendingChangeAt;
    await handlerWith([ref], NOW + 4 * 60_000).handler(storedEvent(event('update', { messageNumber: '8' })), 'e2');
    expect(ref.pendingChangeAt).toBe(zurichStoreDateTime(new Date(NOW + 4 * 60_000)));
    expect(ref.pendingChangeAt > first).toBe(true);
  });

  it.each(['trash', 'remove'])('%s marks the ref gone upstream', async (state) => {
    const ref = live();
    const { handler, updates } = handlerWith([ref]);
    expect(await handler(storedEvent(event(state)), 'e1')).toEqual({ state: 'handled', tenantId: 'scs' });
    expect(updates).toEqual([{ key: 'ref1', patch: { upstreamGone: true, pendingChangeAt: '' } }]);
  });

  it('ignores an unknown resource state', async () => {
    const { handler, updates } = handlerWith([live()]);
    expect((await handler(storedEvent(event('exists')), 'e1')).state).toBe('ignored');
    expect(updates).toEqual([]);
  });

  it('ignores a notification for an archived ref or another resource', async () => {
    const archived = makeRef('ref1', { watchChannelId: 'channel-1', watchResourceId: 'res-1', isArchived: true });
    expect((await handlerWith([archived]).handler(storedEvent(event('update')), 'e1')).state).toBe('ignored');
    const other = makeRef('ref2', { watchChannelId: 'channel-1', watchResourceId: 'res-other' });
    const h = handlerWith([other]);
    expect((await h.handler(storedEvent(event('update')), 'e1')).state).toBe('ignored');
    expect(h.updates).toEqual([]);
  });

  it('ignores a malformed payload', async () => {
    const { handler, updates } = handlerWith([live()]);
    expect((await handler({ ...storedEvent(event('update')), payload: 'x' }, 'e1')).state).toBe('ignored');
    expect(updates).toEqual([]);
  });
});
