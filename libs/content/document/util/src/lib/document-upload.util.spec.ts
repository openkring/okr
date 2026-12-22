import { describe, it, expect } from 'vitest';
import { DocumentModel } from '@okr/shared-models';
import { buildUploadedDocument, contentDocumentPath, planDocumentLinks, planUpload, UploadedDocumentInput, uploadSkipMessage, UploadSkipTexts } from './document-upload.util';

const HASH = 'a'.repeat(64);
const input = (over: Partial<UploadedDocumentInput> = {}): UploadedDocumentInput => ({
  tenantId: 'scs', fullPath: 'p', fileName: 'Bericht.pdf', mimeType: 'application/pdf', size: 12, hash: HASH,
  url: 'https://x', folderKeys: ['f1'], author: { personKey: 'p1', firstName: 'Ann', lastName: 'Muster' }, today: '20261201', ...over,
});
const doc = (over: Partial<DocumentModel> = {}): DocumentModel => Object.assign(new DocumentModel('scs'), { okey: HASH, ...over });

describe('contentDocumentPath', () => {
  it('sanitises the file name', () => {
    expect(contentDocumentPath('scs', HASH, 'Bericht Ä.pdf')).toBe(`tenant/scs/document/${HASH}/Bericht-A.pdf`);
  });
});

describe('buildUploadedDocument', () => {
  it('uses the hash as okey and hash, version 1.0 without prior', () => {
    const d = buildUploadedDocument(input());
    expect(d.okey).toBe(HASH);
    expect(d.hash).toBe(HASH);
    expect(d.version).toBe('1.0');
    expect(d.priorVersionKey).toBe('');
    expect(d.title).toBe('Bericht');
    expect(d.folderKeys).toEqual(['f1']);
    expect(d.authorName).toBe('Ann Muster');
    expect(d.tenants).toEqual(['scs']);
  });
  it('keeps title and bumps the minor version of a prior, taking folderKeys from the argument', () => {
    const prior = doc({ okey: 'old', title: 'Mein Titel', description: 'd', altText: 'a', version: '1.0', folderKeys: ['x'] });
    const d = buildUploadedDocument(input({ prior, folderKeys: ['f2'] }));
    expect(d.title).toBe('Mein Titel');
    expect(d.version).toBe('1.1');
    expect(d.priorVersionKey).toBe('old');
    expect(d.folderKeys).toEqual(['f2']);
  });
  it('falls back to today for an unparseable prior version', () => {
    expect(buildUploadedDocument(input({ prior: doc({ okey: 'o', version: '20260101' }) })).version).toBe('20261201');
  });
  it('resolves a missing mime type from the extension', () => {
    expect(buildUploadedDocument(input({ fileName: 'IMG_1.heic', mimeType: '' })).mimeType).toBe('image/heic');
  });
});

describe('planUpload', () => {
  const T = 'scs';
  it('create when nothing exists', () => expect(planUpload(HASH, undefined, 'f1', T)).toEqual({ op: 'create' }));
  it('refused when the read was refused', () => expect(planUpload(HASH, 'unreadable', 'f1', T)).toEqual({ op: 'refused' }));
  it('none when already in the folder', () => expect(planUpload(HASH, doc({ folderKeys: ['f1'] }), 'f1', T)).toEqual({ op: 'none' }));
  it('addFolder when live and not in the folder', () => expect(planUpload(HASH, doc({ folderKeys: ['f2'] }), 'f1', T)).toEqual({ op: 'addFolder' }));
  it('restore when archived', () => expect(planUpload(HASH, doc({ isArchived: true, folderKeys: ['f2'] }), 'f1', T)).toEqual({ op: 'restore' }));
  it('create for new and none for a live doc at the virtual root', () => {
    expect(planUpload(HASH, undefined, '', T)).toEqual({ op: 'create' });
    expect(planUpload(HASH, doc(), '', T)).toEqual({ op: 'none' });
  });
  it('restore for an archived doc at the virtual root (I2)', () => {
    expect(planUpload(HASH, doc({ isArchived: true, folderKeys: ['f2'] }), '', T)).toEqual({ op: 'restore' });
  });
  it('refused for a doc of another tenant or a system doc (I3)', () => {
    expect(planUpload(HASH, doc({ tenants: ['t2'], folderKeys: ['f2'] }), 'f1', T)).toEqual({ op: 'refused' });
    expect(planUpload(HASH, doc({ tenants: ['system'] }), 'f1', T)).toEqual({ op: 'refused' });
    expect(planUpload(HASH, doc({ tenants: ['t2'], isArchived: true }), '', T)).toEqual({ op: 'refused' });
    expect(planUpload(HASH, doc({ tenants: ['t2', 'scs'], folderKeys: ['f2'] }), 'f1', T)).toEqual({ op: 'addFolder' });
  });
});

describe('buildUploadedDocument self-loop', () => {
  it('throws when the prior has the same content (its okey is the hash)', () => {
    expect(() => buildUploadedDocument(input({ prior: doc({ okey: HASH }) }))).toThrow();
  });
});

describe('uploadSkipMessage (I4)', () => {
  const texts: UploadSkipTexts = {
    refusedOne: '«{file}» refused.', refusedMany: '{count} refused: {files}.',
    existsOne: '«{file}» exists.', existsMany: '{count} exist: {files}.',
  };
  it('is empty when nothing was skipped', () => expect(uploadSkipMessage([], [], texts)).toBe(''));
  it('names a single file', () => {
    expect(uploadSkipMessage(['a.pdf'], [], texts)).toBe('«a.pdf» refused.');
    expect(uploadSkipMessage([], ['b.pdf'], texts)).toBe('«b.pdf» exists.');
  });
  it('counts and lists several files, refused first', () => {
    expect(uploadSkipMessage(['a.pdf', 'b.pdf'], ['c.pdf', 'd.pdf'], texts))
      .toBe('2 refused: a.pdf, b.pdf. 2 exist: c.pdf, d.pdf.');
  });
});

describe('planDocumentLinks', () => {
  it('adds the folder to a live document of the tenant', () => {
    const d = doc({ title: 'A', folderKeys: ['x'] });
    expect(planDocumentLinks([d], 'f1', 'scs')).toEqual({ links: [{ document: d, patch: { folderKeys: ['x', 'f1'] } }], present: [], refused: [] });
  });
  it('skips a document already in the folder and one of another tenant', () => {
    const inFolder = doc({ okey: 'k1', title: 'A', folderKeys: ['f1'] });
    const foreign = Object.assign(new DocumentModel('kring'), { okey: 'k2', title: 'B' });
    expect(planDocumentLinks([inFolder, foreign], 'f1', 'scs')).toEqual({ links: [], present: ['A'], refused: ['B'] });
  });
  it('restores an archived document into the folder only', () => {
    const d = doc({ isArchived: true, folderKeys: ['old'] });
    expect(planDocumentLinks([d], 'f1', 'scs').links[0].patch).toEqual({ isArchived: false, folderKeys: ['f1'] });
  });
  it('links each document once and treats the root as already there', () => {
    const d = doc({ title: 'A', folderKeys: ['x'] });
    expect(planDocumentLinks([d, d], 'f1', 'scs').links).toHaveLength(1);
    expect(planDocumentLinks([d], '', 'scs')).toEqual({ links: [], present: ['A'], refused: [] });
  });
});
