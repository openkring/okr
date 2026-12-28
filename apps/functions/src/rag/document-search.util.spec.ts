import { describe, expect, it } from 'vitest';
import type { RagMessage } from './index';
import { SearchableDoc, WITHOUT_AI_FOUND, WITHOUT_AI_NONE, WITHOUT_CONSENT_FOUND, WITHOUT_CONSENT_NONE, docsInScope, searchDocuments, withoutFallbackTurns } from './document-search.util';

const doc = (title: string, extra: Partial<SearchableDoc> = {}): SearchableDoc => ({
  title,
  description: '',
  tags: '',
  fullPath: `tenant/t1/rag/${title}.pdf`,
  ...extra,
});

describe('searchDocuments', () => {
  it('finds the document whose title shares a word with the question', () => {
    const hits = searchDocuments('Wie lange gilt die Hausordnung?', [doc('Wie wir rudern'), doc('Hausordnung')]);
    expect(hits.map((h) => h.uri)).toEqual(['tenant/t1/rag/Hausordnung.pdf']);
  });

  it('ignores short words and stop words', () => {
    expect(searchDocuments('Welche wann lange gilt eine einen haben kann wird sind', [doc('welche wann lange gilt eine einen haben kann wird sind')])).toEqual([]);
    expect(searchDocuments('die der das', [doc('die der das')])).toEqual([]);
  });

  it('does not care about case or umlauts', () => {
    expect(searchDocuments('ÜBUNGSPLAN', [doc('Ubungsplan')])).toHaveLength(1);
    expect(searchDocuments('uebungsplan', [doc('Übungsplan')])).toHaveLength(0);
    expect(searchDocuments('Gebühren', [doc('GEBUHREN')])).toHaveLength(1);
  });

  it('matches description and tags', () => {
    expect(searchDocuments('Reglement', [doc('Blatt 1', { description: 'Das Reglement' })])).toHaveLength(1);
    expect(searchDocuments('Reglement', [doc('Blatt 1', { tags: 'reglement,verein' })])).toHaveLength(1);
  });

  it('returns at most five, best first', () => {
    const docs = Array.from({ length: 7 }, (_, i) => doc(`Statuten ${i}`));
    docs.push(doc('Statuten Verein Ruderclub', { description: 'Verein Ruderclub' }));
    const hits = searchDocuments('Statuten Verein Ruderclub', docs);
    expect(hits).toHaveLength(5);
    expect(hits[0].uri).toBe('tenant/t1/rag/Statuten Verein Ruderclub.pdf');
  });

  it('title of a source is the file name, uri the full path', () => {
    expect(searchDocuments('Hausordnung', [doc('Hausordnung', { fullPath: 'tenant/t1/rag/regeln/haus.pdf' })])).toEqual([
      { title: 'haus.pdf', uri: 'tenant/t1/rag/regeln/haus.pdf' },
    ]);
  });

  it('gives nothing for no hit, an empty path and legacy documents without fields', () => {
    expect(searchDocuments('Hausordnung', [doc('Boote')])).toEqual([]);
    expect(searchDocuments('Hausordnung', [doc('Hausordnung', { fullPath: '' })])).toEqual([]);
    expect(searchDocuments('Hausordnung', [{ title: 'Hausordnung' } as never, {} as never])).toEqual([]);
  });
});

describe('docsInScope', () => {
  const a = { fullPath: 'tenant/t1/rag/statuten/a.pdf' };
  const b = { fullPath: 'tenant/t1/rag/b.pdf' };
  const other = { fullPath: 'tenant/t2/rag/statuten/c.pdf' };
  const outside = { fullPath: 'tenant/t1/docs/d.pdf' };

  it('keeps only the tenant own rag folder', () => {
    expect(docsInScope([a, b, other, outside], 't1', undefined)).toEqual([a, b]);
  });

  it('compares the scope', () => {
    expect(docsInScope([a, b], 't1', 'statuten')).toEqual([a]);
  });

  it('survives a missing path', () => {
    expect(docsInScope([{} as never], 't1', undefined)).toEqual([]);
  });
});

describe('withoutFallbackTurns', () => {
  const u = (text: string): RagMessage => ({ role: 'user', text });
  const m = (text: string): RagMessage => ({ role: 'model', text });

  it('drops the question and the answer given without Gemini', () => {
    const h = [u('A'), m('Antwort A'), u('B'), m(WITHOUT_AI_NONE), u('C'), m(`${WITHOUT_AI_FOUND}`)];
    expect(withoutFallbackTurns(h)).toEqual([u('A'), m('Antwort A')]);
  });

  it('drops the turns answered while the member had not agreed', () => {
    expect(withoutFallbackTurns([u('A'), m(WITHOUT_CONSENT_NONE), u('B'), m(WITHOUT_CONSENT_FOUND), u('C')])).toEqual([u('C')]);
  });

  it('keeps an ordinary history', () => {
    const h = [u('A'), m('B')];
    expect(withoutFallbackTurns(h)).toEqual(h);
  });

  it('does not throw on an entry without text', () => {
    expect(withoutFallbackTurns([{ role: 'model' } as never, u('A')])).toHaveLength(2);
  });
});
