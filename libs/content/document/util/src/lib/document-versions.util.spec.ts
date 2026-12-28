import { describe, expect, it } from 'vitest';

import { DocumentModel } from '@okr/shared-models';

import { documentVersions, latestVersions, nextDocumentVersion } from './document-versions.util';

const doc = (okey: string, priorVersionKey = ''): DocumentModel =>
  Object.assign(new DocumentModel('scs'), { okey, priorVersionKey });
const keys = (docs: DocumentModel[]): string[] => docs.map((d) => d.okey);

describe('documentVersions', () => {
  const v1 = doc('v1');
  const v2 = doc('v2', 'v1');
  const v3 = doc('v3', 'v2');
  const all = [v1, doc('other'), v3, v2];

  it('returns every version newest first, from any version of the chain', () => {
    for (const start of [v1, v2, v3]) expect(keys(documentVersions(start, all))).toEqual(['v3', 'v2', 'v1']);
  });

  it('returns only the document itself without other versions', () => {
    expect(keys(documentVersions(doc('x'), all))).toEqual(['x']);
  });

  it('ends at a version that is no longer there', () => {
    expect(keys(documentVersions(v3, [v3, v1]))).toEqual(['v3']);
  });

  it('ends on a circle or a self-reference', () => {
    const a = doc('a', 'b');
    const b = doc('b', 'a');
    expect(keys(documentVersions(a, [a, b])).sort()).toEqual(['a', 'b']);
    const self = doc('s', 's');
    expect(keys(documentVersions(self, [self]))).toEqual(['s']);
  });
});

describe('latestVersions', () => {
  it('hides replaced versions and keeps the order', () => {
    expect(keys(latestVersions([doc('v1'), doc('z'), doc('v2', 'v1'), doc('a')]))).toEqual(['z', 'v2', 'a']);
  });

  it('shows the prior version again when the newer one is gone', () => {
    expect(keys(latestVersions([doc('v1')]))).toEqual(['v1']);
  });

  it('keeps a document whose prior version is missing, and legacy docs without the field', () => {
    const legacy = doc('l');
    delete (legacy as Partial<DocumentModel>).priorVersionKey;
    expect(keys(latestVersions([doc('v2', 'gone'), legacy]))).toEqual(['v2', 'l']);
  });

  it('never drops a document linked in a circle', () => {
    expect(latestVersions([doc('a', 'b'), doc('b', 'a')])).toHaveLength(1);
    expect(keys(latestVersions([doc('s', 's')]))).toEqual(['s']);
  });
});

describe('nextDocumentVersion', () => {
  const version = (v: string, okey = 'p', prior = ''): DocumentModel => Object.assign(doc(okey, prior), { version: v });

  it('counts up the prior version', () => {
    expect(nextDocumentVersion(version('1.0'), [], '20261228')).toBe('1.1');
    expect(nextDocumentVersion(version('1.9'), [], '20261228')).toBe('1.10');
  });

  it('continues after the old placeholder x.y', () => {
    const v1 = version('1.0', 'v1');
    const v2 = version('x.y', 'v2', 'v1');
    expect(nextDocumentVersion(v2, [v1, v2], '20261228')).toBe('1.2');
  });

  it('uses the date after a free-text version', () => {
    expect(nextDocumentVersion(version('final'), [], '20261228')).toBe('20261228');
  });
});
