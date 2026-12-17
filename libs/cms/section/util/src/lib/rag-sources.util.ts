export interface RagSource {
  title: string;
  uri: string;
  /** Firebase Storage download URL of the matching RAG document, if found. */
  url?: string;
}

/**
 * The sources of an assistant answer as the member sees them.
 *
 * With Gemini the source names a file only: it is linked by file name, and one without a loaded document
 * with a url is dropped; the same url appears once.
 *
 * Without Gemini (the plain document search) the server found these very documents, so none is dropped.
 * `uri` is the document's full path: only an exact path links; a document without url, or one not loaded,
 * is shown by name. The same path appears once.
 */
export function matchRagSources(sources: RagSource[], docs: { fullPath: string; url?: string }[], withoutAi: boolean): RagSource[] {
  const seen = new Set<string>();
  const result: RagSource[] = [];
  for (const source of sources) {
    if (withoutAi) {
      if (seen.has(source.uri)) continue;
      seen.add(source.uri);
      const url = docs.find((doc) => !!source.uri && doc.fullPath === source.uri)?.url;
      result.push(url ? { ...source, url } : source);
    } else {
      const url = docs.find((doc) => doc.fullPath.split('/').pop() === source.title)?.url;
      if (!url || seen.has(url)) continue;
      seen.add(url);
      result.push({ ...source, url });
    }
  }
  return result;
}
