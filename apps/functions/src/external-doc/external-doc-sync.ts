// The half-hourly external-doc job: keeps every Drive watch channel alive and imports a snapshot once a
// change has been quiet for EXTDOC_QUIET_MS. One ref's failure is logged by okey and counted; the rest still run.
import { randomUUID } from 'node:crypto';
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { ExternalDocCollection, ExternalDocModel, ProviderConnectionModel, ProviderTokenCollection } from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import { TokenRevokedError, UpstreamGoneError } from './gdrive-client';
import { dueForImport, needsRenewal } from './external-doc.decide';
import { channelToken } from './signing';
import { accessTokenFor, importWithToken, realImportDeps, recordRefFailure, type ImportDeps } from './import-snapshot';

/** Drive caps a files.watch expiry at 86 400 s; ask for a little less. */
const WATCH_TTL_MS = 86_000_000;

export interface SyncDeps extends ImportDeps {
  /** Refs that are neither archived nor gone upstream. */
  listActiveRefs(): Promise<ExternalDocModel[]>;
  newChannelId(): string;
  webhookAddress(): string;
  /** Deletes pending OAuth grants (provider-tokens/pending_*) that expired before `nowMs`; returns how many. */
  deleteExpiredGrants(nowMs: number): Promise<number>;
}

/** The Drive push-notification receiver (the `webhooks` function, client `gdrive`). */
export function gdriveWebhookAddress(projectId: string | undefined = process.env['GCLOUD_PROJECT']): string {
  if (!projectId) throw new Error('external-doc: no project id for the Drive webhook address');
  return `https://europe-west6-${projectId}.cloudfunctions.net/webhooks/gdrive`;
}

export async function runExternalDocSync(nowMs: number, deps: SyncDeps): Promise<{ imported: number; renewed: number; failed: number }> {
  const counts = { imported: 0, renewed: 0, failed: 0 };
  const connections = new Map<string, Promise<ProviderConnectionModel | undefined>>();
  const tokens = new Map<string, Promise<string>>();
  const dead = new Set<string>(); // connections whose token was revoked in this run
  try {
    await deps.deleteExpiredGrants(nowMs);
  } catch (err) {
    logger.warn('externalDocSync: expired grants not deleted', { error: err instanceof Error ? err.name : 'unknown' });
  }

  const connectionOf = (key: string) => {
    if (!connections.has(key)) connections.set(key, deps.readConnection(key));
    return connections.get(key) as Promise<ProviderConnectionModel | undefined>;
  };
  const tokenOf = (conn: ProviderConnectionModel) => {
    if (!tokens.has(conn.okey)) tokens.set(conn.okey, accessTokenFor(conn, deps));
    return tokens.get(conn.okey) as Promise<string>;
  };

  for (const ref of await deps.listActiveRefs()) {
    const conn = await connectionOf(ref.connectionKey);
    if (conn?.status !== 'active' || dead.has(conn.okey)) continue;
    const renew = needsRenewal(ref, nowMs);
    if (!renew && !dueForImport(ref, nowMs)) continue;

    let current = ref;
    try {
      const token = await tokenOf(conn);
      if (renew) {
        current = await renewChannel(ref, token, nowMs, deps);
        counts.renewed++;
      }
      if (dueForImport(current, nowMs)) {
        if ((await importWithToken(current, token, deps)) !== 'unchanged') counts.imported++;
      }
    } catch (err) {
      counts.failed++;
      if (err instanceof TokenRevokedError) dead.add(conn.okey);
      logger.error('externalDocSync: ref failed', { refKey: ref.okey, error: err instanceof Error ? err.name : 'unknown', message: err instanceof Error ? err.message : '' });
    }
  }
  if (counts.imported + counts.renewed + counts.failed > 0) logger.info('externalDocSync', counts);
  return counts;
}

/** Opens a new Drive watch channel on a file (signed channel token, expiry WATCH_TTL_MS ahead); returns the ref fields to store. */
export async function openWatch(fileId: string, token: string, nowMs: number, deps: Pick<SyncDeps, 'drive' | 'secrets' | 'newChannelId' | 'webhookAddress'>): Promise<Pick<ExternalDocModel, 'watchChannelId' | 'watchResourceId' | 'watchExpiresAt'>> {
  const channelId = deps.newChannelId();
  const { signingKey } = deps.secrets();
  const watch = await deps.drive.watchFile(token, fileId, channelId, deps.webhookAddress(), channelToken(channelId, signingKey), nowMs + WATCH_TTL_MS);
  return { watchChannelId: channelId, watchResourceId: watch.resourceId, watchExpiresAt: watch.expiration };
}

/**
 * New channel first, then stop the old one, so the file is never unwatched. The new channel is stored at once,
 * so a failing reconcile cannot orphan it (and create another one every slot).
 */
async function renewChannel(ref: ExternalDocModel, token: string, nowMs: number, deps: SyncDeps): Promise<ExternalDocModel> {
  try {
    const channel = await openWatch(ref.fileId, token, nowMs, deps);
    if (ref.watchChannelId && ref.watchResourceId) {
      try {
        await deps.drive.stopChannel(token, ref.watchChannelId, ref.watchResourceId);
      } catch (err) {
        // the old channel expires by itself within a day; its notifications are still verified by token
        logger.warn('externalDocSync: old channel not stopped', { refKey: ref.okey, error: err instanceof Error ? err.name : 'unknown' });
      }
    }
    await deps.updateRef(ref.okey, channel);
    const renewed = { ...ref, ...channel };
    return { ...renewed, ...(await reconcile(renewed, token, nowMs, deps)) };
  } catch (err) {
    await recordRefFailure(ref.okey, err, deps);
    throw err;
  }
}

/** A version newer than the imported one sets pendingChangeAt, so a lost notification costs at most one renewal cycle. */
async function reconcile(ref: ExternalDocModel, token: string, nowMs: number, deps: SyncDeps): Promise<Partial<ExternalDocModel>> {
  const meta = await deps.drive.getFileMeta(token, ref.fileId);
  if (meta.trashed) throw new UpstreamGoneError('drive file trashed');
  if (meta.version === ref.importedVersion) return {};
  const patch: Partial<ExternalDocModel> = { upstreamVersion: meta.version };
  if (!ref.pendingChangeAt) patch.pendingChangeAt = zurichStoreDateTime(new Date(nowMs));
  await deps.updateRef(ref.okey, patch);
  return patch;
}

export const realSyncDeps: SyncDeps = {
  ...realImportDeps,
  listActiveRefs: async () => {
    const snap = await getFirestore().collection(ExternalDocCollection).where('isArchived', '==', false).get();
    return snap.docs
      .map((d) => ({ ...d.data(), okey: d.id }) as ExternalDocModel)
      .filter((r) => !r.upstreamGone);
  },
  newChannelId: () => randomUUID(),
  webhookAddress: () => gdriveWebhookAddress(),
  deleteExpiredGrants: async (nowMs) => {
    // only pending grants carry expiresAt; sealed connection tokens never match
    const snap = await getFirestore().collection(ProviderTokenCollection).where('expiresAt', '<', nowMs).limit(200).get();
    await Promise.all(snap.docs.map((d) => d.ref.delete()));
    return snap.size;
  },
};
