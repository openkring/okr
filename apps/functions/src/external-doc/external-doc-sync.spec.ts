import { describe, expect, it, vi } from 'vitest';
import { logger } from 'firebase-functions/v2';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import { TokenRevokedError, UpstreamGoneError } from './gdrive-client';
import { channelToken } from './signing';
import { gdriveWebhookAddress, runExternalDocSync } from './external-doc-sync';
import { EXTDOC_ERROR } from './import-snapshot';
import { fakeDeps, makeConnection, makeFolder, makeRef, meta, NOW, SIGNING_KEY } from './external-doc.fakes';

vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

/** A ref whose channel is fresh and has nothing pending: the run must leave it alone. */
const idle = (okey: string, patch = {}) => makeRef(okey, { pendingChangeAt: '', importedVersion: '7', ...patch });

describe('gdriveWebhookAddress', () => {
  it('points at the webhooks function in europe-west6', () => {
    expect(gdriveWebhookAddress('demo-project')).toBe('https://europe-west6-demo-project.cloudfunctions.net/webhooks/gdrive');
  });

  it('throws without a project id', () => {
    expect(() => gdriveWebhookAddress('')).toThrow();
  });
});

describe('runExternalDocSync', () => {
  it('folder rights revoked: no upload, the ref is flagged and skipped from then on; other refs still import', async () => {
    const f = fakeDeps({
      refs: [makeRef('ref1', { folderKey: 'closed' }), makeRef('ref2')],
      folders: [makeFolder(), makeFolder({ okey: 'closed', membersMayUpload: false })],
    });
    await expect(runExternalDocSync(NOW, f.deps)).resolves.toEqual({ imported: 1, renewed: 0, failed: 1 });
    expect(f.uploads).toHaveLength(1);
    expect(f.refs.get('ref1')).toMatchObject({ lastError: EXTDOC_ERROR.notAllowed, autoImport: false, pendingChangeAt: '', importedVersion: '5' });
    expect(f.calls).toContain('stop:old-channel');
    expect(f.refs.get('ref1')).toMatchObject({ watchChannelId: '', watchResourceId: '', watchExpiresAt: 0 });
    // later runs neither import nor re-open its channel, even though it has none
    f.calls.length = 0;
    await expect(runExternalDocSync(NOW + 23 * 3_600_000, f.deps)).resolves.toMatchObject({ failed: 0 });
    expect(f.calls.filter((c) => c.includes('ref1'))).toEqual([]);
  });

  it('deletes expired pending grants; a failure there does not stop the run', async () => {
    const f = fakeDeps();
    vi.mocked(f.deps.deleteExpiredGrants).mockRejectedValueOnce(new Error('unavailable'));
    await expect(runExternalDocSync(NOW, f.deps)).resolves.toEqual({ imported: 1, renewed: 0, failed: 0 });
    expect(f.deps.deleteExpiredGrants).toHaveBeenCalledWith(NOW);
  });

  it('imports a ref whose change has been quiet long enough', async () => {
    const f = fakeDeps();
    await expect(runExternalDocSync(NOW, f.deps)).resolves.toEqual({ imported: 1, renewed: 0, failed: 0 });
    expect(f.refs.get('ref1')?.importedVersion).toBe('7');
  });

  it('leaves an idle ref with a fresh channel alone, without any Google call', async () => {
    const f = fakeDeps({ refs: [idle('ref1')] });
    await expect(runExternalDocSync(NOW, f.deps)).resolves.toEqual({ imported: 0, renewed: 0, failed: 0 });
    expect(f.calls).toEqual([]);
  });

  it('does not import while the document is still being edited', async () => {
    const f = fakeDeps({ refs: [makeRef('ref1', { pendingChangeAt: zurichStoreDateTime(new Date(NOW - 60_000)) })] });
    await expect(runExternalDocSync(NOW, f.deps)).resolves.toEqual({ imported: 0, renewed: 0, failed: 0 });
    expect(f.drive.fetchBytes).not.toHaveBeenCalled();
  });

  it('renewal creates the new channel before stopping the old one and stores it', async () => {
    const f = fakeDeps({ refs: [idle('ref1', { watchExpiresAt: NOW + 3_600_000 })] });
    await expect(runExternalDocSync(NOW, f.deps)).resolves.toEqual({ imported: 0, renewed: 1, failed: 0 });
    const watch = f.calls.findIndex((c) => c.startsWith('watch:'));
    const stop = f.calls.indexOf('stop:old-channel');
    expect(watch).toBeGreaterThanOrEqual(0);
    expect(stop).toBeGreaterThan(watch);
    expect(f.drive.watchFile).toHaveBeenCalledWith(
      'access-refresh-conn1', 'file-ref1', 'channel-1', 'https://europe-west6-demo.cloudfunctions.net/webhooks/gdrive',
      channelToken('channel-1', SIGNING_KEY), NOW + 86_000_000,
    );
    expect(f.drive.stopChannel).toHaveBeenCalledWith('access-refresh-conn1', 'old-channel', 'old-resource');
    expect(f.refs.get('ref1')).toMatchObject({ watchChannelId: 'channel-1', watchResourceId: 'res-channel-1', watchExpiresAt: NOW + 86_000_000 });
  });

  it('renewal reconciles a lost notification: a newer version sets pendingChangeAt', async () => {
    const f = fakeDeps({ refs: [idle('ref1', { watchExpiresAt: 0, importedVersion: '5' })], meta: meta({ version: '9' }) });
    await runExternalDocSync(NOW, f.deps);
    expect(f.refs.get('ref1')).toMatchObject({ upstreamVersion: '9', pendingChangeAt: zurichStoreDateTime(new Date(NOW)) });
    expect(f.drive.fetchBytes).not.toHaveBeenCalled(); // imported after the quiet period, in a later slot
  });

  it('renewal with an unchanged version leaves pendingChangeAt empty', async () => {
    const f = fakeDeps({ refs: [idle('ref1', { watchExpiresAt: 0 })] });
    await runExternalDocSync(NOW, f.deps);
    expect(f.refs.get('ref1')?.pendingChangeAt).toBe('');
  });

  it('a failing stop of the old channel does not undo the renewal', async () => {
    const f = fakeDeps({ refs: [idle('ref1', { watchExpiresAt: 0 })] });
    f.drive.stopChannel.mockRejectedValueOnce(new Error('drive channel stop failed: 500'));
    await expect(runExternalDocSync(NOW, f.deps)).resolves.toEqual({ imported: 0, renewed: 1, failed: 0 });
    expect(f.refs.get('ref1')?.watchChannelId).toBe('channel-1');
  });

  it('a failing reconcile after renewal still stores the new channel', async () => {
    const f = fakeDeps({ refs: [idle('ref1', { watchExpiresAt: 0 })] });
    f.drive.getFileMeta.mockRejectedValueOnce(new Error('drive file meta failed: 503'));
    await expect(runExternalDocSync(NOW, f.deps)).resolves.toEqual({ imported: 0, renewed: 0, failed: 1 });
    expect(f.refs.get('ref1')).toMatchObject({ watchChannelId: 'channel-1', watchResourceId: 'res-channel-1', watchExpiresAt: NOW + 86_000_000 });
  });

  it('renewal of a deleted file marks the ref upstreamGone', async () => {
    const f = fakeDeps({ refs: [idle('ref1', { watchExpiresAt: 0 })] });
    f.drive.watchFile.mockRejectedValueOnce(new UpstreamGoneError());
    await expect(runExternalDocSync(NOW, f.deps)).resolves.toEqual({ imported: 0, renewed: 0, failed: 1 });
    expect(f.refs.get('ref1')).toMatchObject({ upstreamGone: true, watchChannelId: 'old-channel' });
  });

  it('TokenRevokedError: connection expired, no further Google call for its other refs in the same run', async () => {
    const f = fakeDeps({ refs: [makeRef('ref1'), makeRef('ref2'), makeRef('ref3', { connectionKey: 'conn2' })], connections: [makeConnection('conn1'), makeConnection('conn2')] });
    f.drive.refreshAccess.mockRejectedValueOnce(new TokenRevokedError());
    await expect(runExternalDocSync(NOW, f.deps)).resolves.toEqual({ imported: 1, renewed: 0, failed: 1 });
    expect(f.connections.get('conn1')?.status).toBe('expired');
    expect(f.calls.filter((c) => c.endsWith(':file-ref2') || c.includes('conn1'))).toEqual([]);
    expect(f.refs.get('ref3')?.importedVersion).toBe('7');
  });

  it('skips refs of an expired or revoked connection', async () => {
    const f = fakeDeps({
      refs: [makeRef('ref1'), makeRef('ref2', { connectionKey: 'conn2' })],
      connections: [makeConnection('conn1', { status: 'expired' }), makeConnection('conn2', { status: 'revoked' })],
    });
    await expect(runExternalDocSync(NOW, f.deps)).resolves.toEqual({ imported: 0, renewed: 0, failed: 0 });
    expect(f.calls).toEqual([]);
  });

  it('refreshes the access token once per connection', async () => {
    const f = fakeDeps({ refs: [makeRef('ref1'), makeRef('ref2')] });
    await runExternalDocSync(NOW, f.deps);
    expect(f.drive.refreshAccess).toHaveBeenCalledTimes(1);
  });

  it('one ref throwing does not stop the next', async () => {
    const f = fakeDeps({ refs: [makeRef('ref1'), makeRef('ref2')] });
    f.drive.fetchBytes.mockRejectedValueOnce(new Error('drive fetch failed: 500'));
    await expect(runExternalDocSync(NOW, f.deps)).resolves.toEqual({ imported: 1, renewed: 0, failed: 1 });
    expect(f.refs.get('ref2')?.importedVersion).toBe('7');
    expect(logger.error).toHaveBeenCalledWith('externalDocSync: ref failed', { refKey: 'ref1', error: 'Error', message: 'drive fetch failed: 500' });
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain('file-ref1');
  });
});
