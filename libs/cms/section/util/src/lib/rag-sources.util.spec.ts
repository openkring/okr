import { matchRagSources } from './rag-sources.util';

const docs = [
  { fullPath: 'tenant/scs/rag/a/Statuten.pdf', url: 'https://u/a' },
  { fullPath: 'tenant/scs/rag/b/Statuten.pdf', url: 'https://u/b' },
  { fullPath: 'tenant/scs/rag/Ohne.pdf', url: '' },
];

describe('matchRagSources', () => {
  describe('without Gemini', () => {
    it('links by the exact path', () => {
      const r = matchRagSources([{ title: 'Statuten.pdf', uri: 'tenant/scs/rag/b/Statuten.pdf' }], docs, true);
      expect(r).toEqual([{ title: 'Statuten.pdf', uri: 'tenant/scs/rag/b/Statuten.pdf', url: 'https://u/b' }]);
    });

    it('shows a same-named file of another folder by name, not linked', () => {
      const r = matchRagSources([{ title: 'Statuten.pdf', uri: 'tenant/scs/rag/c/Statuten.pdf' }], docs, true);
      expect(r).toEqual([{ title: 'Statuten.pdf', uri: 'tenant/scs/rag/c/Statuten.pdf' }]);
    });

    it('shows a document without url by name', () => {
      const r = matchRagSources([{ title: 'Ohne.pdf', uri: 'tenant/scs/rag/Ohne.pdf' }], docs, true);
      expect(r).toEqual([{ title: 'Ohne.pdf', uri: 'tenant/scs/rag/Ohne.pdf' }]);
    });

    it('shows the same document once', () => {
      const s = { title: 'Statuten.pdf', uri: 'tenant/scs/rag/a/Statuten.pdf' };
      expect(matchRagSources([s, { ...s }], docs, true)).toHaveLength(1);
    });
  });

  describe('with Gemini', () => {
    it('links by file name, drops sources without url, deduplicates by url', () => {
      const r = matchRagSources([
        { title: 'Statuten.pdf', uri: 'x/1' },
        { title: 'Statuten.pdf', uri: 'x/2' },
        { title: 'Ohne.pdf', uri: 'x/3' },
        { title: 'Unbekannt.pdf', uri: 'x/4' },
      ], docs, false);
      expect(r).toEqual([{ title: 'Statuten.pdf', uri: 'x/1', url: 'https://u/a' }]);
    });
  });
});
