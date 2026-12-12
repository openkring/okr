import { describe, expect, it } from 'vitest';
import { DocumentModel } from '@okr/shared-models';
import { zurichStoreDate, zurichStoreDateTime } from '@okr/shared-util-core';
import { ExportTooLargeError, TokenRevokedError, UpstreamGoneError } from './gdrive-client';
import { EXTDOC_ERROR, importSnapshot } from './import-snapshot';
import { fakeDeps, makeConnection, makeFolder, makeRef, meta, NOW, sha } from './external-doc.fakes';

describe('importSnapshot', () => {
  it.each([
    ['folder closed to members', { folders: [makeFolder({ membersMayUpload: false })] }],
    ['folder made a learning room', { folders: [makeFolder({ learningRoom: true })] }],
    ['folder archived', { folders: [makeFolder({ isArchived: true })] }],
    ['folder gone', { folders: [] }],
    ['owner left the tenant', { users: { uid1: { tenants: ['other'], personKey: 'person1' } } }],
    ['owner user deleted', { users: {} }],
  ])('%s: no Drive call, no upload, ref flagged notAllowed and auto-import off', async (_case, opts) => {
    const f = fakeDeps(opts);
    await expect(importSnapshot('ref1', f.deps)).rejects.toMatchObject({ name: 'FolderNotAllowedError' });
    expect(f.drive.getFileMeta).not.toHaveBeenCalled();
    expect(f.uploads).toEqual([]);
    expect(f.refs.get('ref1')).toMatchObject({
      lastError: EXTDOC_ERROR.notAllowed, autoImport: false, pendingChangeAt: '', watchChannelId: '', watchResourceId: '', watchExpiresAt: 0,
    });
    expect(f.calls).toContain('stop:old-channel');
  });

  it('folder rights revoked: a failing channel stop still flags the ref', async () => {
    const f = fakeDeps({ folders: [] });
    f.drive.stopChannel.mockRejectedValueOnce(new Error('drive channel stop failed: 500'));
    await expect(importSnapshot('ref1', f.deps)).rejects.toMatchObject({ name: 'FolderNotAllowedError' });
    expect(f.refs.get('ref1')).toMatchObject({ lastError: EXTDOC_ERROR.notAllowed, watchChannelId: '', watchExpiresAt: 0 });
  });

  it('unchanged version: no fetch, no upload, pendingChangeAt cleared', async () => {
    const f = fakeDeps({ refs: [makeRef('ref1', { importedVersion: '7' })] });
    await expect(importSnapshot('ref1', f.deps)).resolves.toBe('unchanged');
    expect(f.drive.fetchBytes).not.toHaveBeenCalled();
    expect(f.uploads).toEqual([]);
    expect(f.refs.get('ref1')?.pendingChangeAt).toBe('');
  });

  it('new bytes: uploads and creates the document (D5), prior = previous latestDocumentKey', async () => {
    const f = fakeDeps();
    await expect(importSnapshot('ref1', f.deps)).resolves.toBe('imported');
    const key = sha(f.bytes);
    expect(f.uploads).toEqual([{ path: `tenant/scs/document/${key}/Protokoll-GV.pdf`, size: 3, contentType: 'application/pdf' }]);
    const doc = f.docs.get(key);
    expect(doc).toMatchObject({
      okey: key,
      hash: key,
      tenants: ['scs'],
      folderKeys: ['folder1'],
      source: 'external',
      url: 'https://docs.google.com/document/d/x/edit',
      version: '7',
      priorVersionKey: 'olddoc',
      title: 'Protokoll GV',
      mimeType: 'application/pdf',
      size: 3,
      authorKey: 'person1',
      fullPath: `tenant/scs/document/${key}/Protokoll-GV.pdf`,
      dateOfDocLastUpdate: zurichStoreDate(new Date(NOW)),
      renderings: [],
    });
    expect(f.refs.get('ref1')).toMatchObject({
      title: 'Protokoll GV',
      importedVersion: '7',
      upstreamVersion: '7',
      latestDocumentKey: key,
      lastImportAt: zurichStoreDateTime(new Date(NOW)),
      pendingChangeAt: '',
      lastError: '',
    });
  });

  it('opens the sealed refresh token with the connection okey and refreshes with the client secrets', async () => {
    const f = fakeDeps();
    await importSnapshot('ref1', f.deps);
    expect(f.drive.refreshAccess).toHaveBeenCalledWith('refresh-conn1', 'cid', 'csecret');
    expect(f.drive.getFileMeta).toHaveBeenCalledWith('access-refresh-conn1', 'file-ref1');
  });

  it('first import has no prior version', async () => {
    const f = fakeDeps({ refs: [makeRef('ref1', { latestDocumentKey: '' })] });
    await importSnapshot('ref1', f.deps);
    expect(f.docs.get(sha(f.bytes))?.priorVersionKey).toBe('');
  });

  it('same bytes as an existing doc: deduplicated, folder added, no upload, no second doc', async () => {
    const bytes = new Uint8Array([9, 9]);
    const existing = new DocumentModel('scs');
    Object.assign(existing, { okey: sha(bytes), folderKeys: ['other'], isArchived: true });
    const f = fakeDeps({ docs: [existing], bytes });
    await expect(importSnapshot('ref1', f.deps)).resolves.toBe('deduplicated');
    expect(f.uploads).toEqual([]);
    expect(f.docs.size).toBe(1);
    expect(f.docs.get(sha(bytes))).toMatchObject({ folderKeys: ['other', 'folder1'], isArchived: false });
    expect(f.refs.get('ref1')).toMatchObject({ latestDocumentKey: sha(bytes), importedVersion: '7', pendingChangeAt: '' });
  });

  it('a race on create (doc appeared meanwhile) is treated as deduplicated', async () => {
    const f = fakeDeps();
    const key = sha(f.bytes);
    const winner = new DocumentModel('scs');
    Object.assign(winner, { okey: key, folderKeys: [] });
    f.deps.createDocument = async () => { f.docs.set(key, winner); return false; };
    await expect(importSnapshot('ref1', f.deps)).resolves.toBe('deduplicated');
    expect(winner.folderKeys).toEqual(['folder1']);
  });

  it('never touches a doc with the same content owned by another tenant', async () => {
    const existing = new DocumentModel('other');
    const f = fakeDeps();
    Object.assign(existing, { okey: sha(f.bytes), folderKeys: [] });
    f.docs.set(existing.okey, existing);
    await expect(importSnapshot('ref1', f.deps)).rejects.toThrow();
    expect(existing.folderKeys).toEqual([]);
    expect(f.refs.get('ref1')?.lastError).toBe(EXTDOC_ERROR.failed);
  });

  it('refuses a connection that is not active, without any Google call', async () => {
    const f = fakeDeps({ connections: [makeConnection('conn1', { status: 'expired' })] });
    await expect(importSnapshot('ref1', f.deps)).rejects.toThrow();
    expect(f.calls).toEqual([]);
  });

  it('TokenRevokedError: the connection turns expired with the reconnect error', async () => {
    const f = fakeDeps();
    f.drive.refreshAccess.mockRejectedValueOnce(new TokenRevokedError());
    await expect(importSnapshot('ref1', f.deps)).rejects.toBeInstanceOf(TokenRevokedError);
    expect(f.connections.get('conn1')).toMatchObject({ status: 'expired', lastError: EXTDOC_ERROR.reconnect });
  });

  it('UpstreamGoneError: the ref turns upstreamGone, no further work', async () => {
    const f = fakeDeps();
    f.drive.getFileMeta.mockRejectedValueOnce(new UpstreamGoneError());
    await expect(importSnapshot('ref1', f.deps)).rejects.toBeInstanceOf(UpstreamGoneError);
    expect(f.refs.get('ref1')).toMatchObject({ upstreamGone: true, pendingChangeAt: '' });
    expect(f.drive.fetchBytes).not.toHaveBeenCalled();
  });

  it('a trashed file counts as gone upstream', async () => {
    const f = fakeDeps({ meta: meta({ trashed: true }) });
    await expect(importSnapshot('ref1', f.deps)).rejects.toBeInstanceOf(UpstreamGoneError);
    expect(f.refs.get('ref1')?.upstreamGone).toBe(true);
  });

  it('ExportTooLargeError: lastError tooLarge, pendingChangeAt cleared', async () => {
    const f = fakeDeps();
    f.drive.fetchBytes.mockRejectedValueOnce(new ExportTooLargeError());
    await expect(importSnapshot('ref1', f.deps)).rejects.toBeInstanceOf(ExportTooLargeError);
    expect(f.refs.get('ref1')).toMatchObject({ lastError: EXTDOC_ERROR.tooLarge, pendingChangeAt: '' });
  });

  it('a download above the document cap: refused before fetching, flagged tooLarge, pendingChangeAt cleared', async () => {
    const f = fakeDeps({ meta: meta({ mimeType: 'application/pdf', size: 25 * 1024 * 1024 + 1 }) });
    await expect(importSnapshot('ref1', f.deps)).rejects.toBeInstanceOf(ExportTooLargeError);
    expect(f.drive.fetchBytes).not.toHaveBeenCalled();
    expect(f.refs.get('ref1')).toMatchObject({ lastError: EXTDOC_ERROR.tooLarge, pendingChangeAt: '' });
  });

  it('unsupported file type: lastError unsupported, pendingChangeAt cleared, nothing fetched', async () => {
    const f = fakeDeps({ meta: meta({ mimeType: 'application/vnd.google-apps.form' }) });
    await expect(importSnapshot('ref1', f.deps)).rejects.toThrow();
    expect(f.refs.get('ref1')).toMatchObject({ lastError: EXTDOC_ERROR.unsupported, pendingChangeAt: '' });
    expect(f.drive.fetchBytes).not.toHaveBeenCalled();
  });

  it('an uploaded binary is downloaded as is, named by its Drive name', async () => {
    const f = fakeDeps({ meta: meta({ name: 'Budget.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }) });
    await importSnapshot('ref1', f.deps);
    expect(f.drive.fetchBytes).toHaveBeenCalledWith(expect.any(String), 'file-ref1', { kind: 'download', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    expect(f.uploads[0].path.endsWith('/Budget.xlsx')).toBe(true);
  });

  it('any other failure: lastError failed, pendingChangeAt kept for the next slot', async () => {
    const f = fakeDeps();
    const pending = f.refs.get('ref1')?.pendingChangeAt;
    f.drive.fetchBytes.mockRejectedValueOnce(new Error('drive fetch failed: 500'));
    await expect(importSnapshot('ref1', f.deps)).rejects.toThrow('500');
    expect(f.refs.get('ref1')).toMatchObject({ lastError: EXTDOC_ERROR.failed, pendingChangeAt: pending });
  });
});
