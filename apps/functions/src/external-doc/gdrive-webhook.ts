// Drive push notifications (files.watch) on the shared webhook receiver (_webhooks), client `gdrive`.
// The body is empty; everything is in the X-Goog-* headers. The channel token is an HMAC of the channel id
// (signing.ts), so a guessed channel id without its token gets 401 before anything is stored.
// The handler only marks the ref: the half-hourly job imports after the quiet period (D2).
// Logs carry the ref okey only, never channel tokens, resource URIs or file ids.
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { ExternalDocCollection, type ExternalDocModel } from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import type { WebhookHandler } from '../_webhooks/process';
import type { WebhookClient, WebhookRequest } from '../_webhooks/types';
import { extdocSigningKey } from './secrets';
import { verifyChannelToken } from './signing';

export interface GdriveEvent {
  channelId: string;
  resourceId: string;
  /** X-Goog-Resource-State: sync | update | change | trash | untrash | remove | … */
  state: string;
  messageNumber: string;
  /** X-Goog-Changed, e.g. `content,properties` ('' when absent). */
  changed: string;
}

const CHANGE_STATES = ['update', 'change', 'untrash'];
const GONE_STATES = ['trash', 'remove'];

/**
 * One event from the headers. The body is ignored (Drive sends none). Throws without a channel id. Without a message
 * number there is no stable dedupe key: no event (acknowledged, nothing stored).
 */
export function splitGdriveEvent(req: WebhookRequest): GdriveEvent[] {
  const h = (name: string) => (req.header(name) ?? '').trim();
  const channelId = h('X-Goog-Channel-ID');
  if (!channelId) throw new Error('drive notification without a channel id');
  const messageNumber = h('X-Goog-Message-Number');
  if (!messageNumber) return [];
  return [{
    channelId,
    resourceId: h('X-Goog-Resource-ID'),
    state: h('X-Goog-Resource-State'),
    messageNumber,
    changed: h('X-Goog-Changed'),
  }];
}

const isEvent = (v: unknown): v is GdriveEvent => {
  if (typeof v !== 'object' || v === null) return false;
  const e = v as Record<string, unknown>;
  return ['channelId', 'resourceId', 'state', 'messageNumber', 'changed'].every((k) => typeof e[k] === 'string');
};

export const gdriveClient: WebhookClient = {
  id: 'gdrive',
  type: 'gdrive',
  auth: {
    kind: 'record-token',
    verify: (req, key) => verifyChannelToken(req.header('X-Goog-Channel-ID') ?? '', req.header('X-Goog-Channel-Token') ?? '', key),
    secret: extdocSigningKey,
  },
  tenant: { resolve: 'record' },
  split: (_raw, req) => splitGdriveEvent(req),
  dedupeKey: (event) => {
    if (!isEvent(event) || !event.messageNumber) throw new Error('drive notification is not an event');
    return `${event.channelId}:${event.messageNumber}`;
  },
  maxBodyBytes: 4_096,
  retentionDays: 30,
};

export interface GdriveWebhookDeps {
  now(): number;
  findRefByChannel(channelId: string): Promise<ExternalDocModel | undefined>;
  updateRef(refKey: string, patch: Partial<ExternalDocModel>): Promise<void>;
}

/** The ref change a notification means, or undefined when it means nothing. Pure. */
export function gdrivePatch(state: string, nowMs: number): Partial<ExternalDocModel> | undefined {
  // every change restarts the quiet period: pendingChangeAt always moves to now
  if (CHANGE_STATES.includes(state)) return { pendingChangeAt: zurichStoreDateTime(new Date(nowMs)), upstreamGone: false };
  if (GONE_STATES.includes(state)) return { upstreamGone: true, pendingChangeAt: '' };
  return undefined; // sync (the channel's first message) and anything unknown
}

export function makeGdriveHandler(deps: GdriveWebhookDeps): WebhookHandler {
  return async (event) => {
    if (!isEvent(event.payload)) return { state: 'ignored' };
    const payload = event.payload;
    const patch = gdrivePatch(payload.state, deps.now());
    if (!patch) return { state: 'ignored' };
    // an unknown channel (stopped, renewed, unlinked) is acknowledged without effect, so Google stops retrying
    const ref = await deps.findRefByChannel(payload.channelId);
    if (!ref || ref.isArchived) return { state: 'ignored' };
    if (ref.watchResourceId && payload.resourceId !== ref.watchResourceId) return { state: 'ignored' };
    await deps.updateRef(ref.okey, patch);
    logger.info('gdriveHandler', { refKey: ref.okey, state: payload.state });
    return { state: 'handled', tenantId: ref.tenants[0] };
  };
}

export const gdriveHandler: WebhookHandler = makeGdriveHandler({
  now: () => Date.now(),
  findRefByChannel: async (channelId) => {
    const snap = await getFirestore().collection(ExternalDocCollection).where('watchChannelId', '==', channelId).limit(1).get();
    const d = snap.docs[0];
    return d ? ({ ...d.data(), okey: d.id } as ExternalDocModel) : undefined;
  },
  updateRef: async (key, patch) => { await getFirestore().collection(ExternalDocCollection).doc(key).update(patch); },
});
