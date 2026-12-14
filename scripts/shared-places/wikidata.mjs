// Network side of the Wikidata pictures (spec 1.229 §8.2): read-only GETs against query.wikidata.org and the
// Commons API, 1 request per second, retry on 429 honouring Retry-After. The pure logic is in wikidata.logic.mjs.
import { BATCH_SIZE, MAX_SVG_BYTES, batches, parseWikidataResults, wikidataQuery } from './wikidata.logic.mjs';

export const USER_AGENT = 'okr-shared-places/1.0 (https://github.com/openkring/okr)';
const SPARQL_URL = 'https://query.wikidata.org/sparql';
const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';

let last = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** GET with the descriptive User-Agent, at most one request per second, up to 5 retries on 429 / 503 (Retry-After). */
export async function politeFetch(url, init = {}) {
  for (let attempt = 0; ; attempt++) {
    const wait = last + 1000 - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    const res = await fetch(url, { ...init, headers: { 'user-agent': USER_AGENT, ...init.headers } });
    if ((res.status === 429 || res.status === 503) && attempt < 5) {
      const retry = Number(res.headers.get('retry-after'));
      await sleep((Number.isFinite(retry) && retry > 0 ? retry : 2 ** attempt) * 1000);
      continue;
    }
    if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
    return res;
  }
}

/** Items (and their coat of arms / flag files) for `ids` of identifier property `prop`, in batches of 200. */
export async function queryWikidata(prop, ids) {
  const out = [];
  for (const batch of batches([...new Set(ids)], BATCH_SIZE)) {
    const url = `${SPARQL_URL}?format=json&query=${encodeURIComponent(wikidataQuery(prop, batch))}`;
    const res = await politeFetch(url, { headers: { accept: 'application/sparql-results+json' } });
    out.push(...parseWikidataResults(await res.json(), prop));
  }
  return out;
}

/** Commons `extmetadata` of files (titles without «File:»), in batches of 50: Map<title, extmetadata>. */
export async function fetchExtmetadata(titles) {
  const out = new Map();
  for (const batch of batches([...new Set(titles)], 50)) {
    const params = new URLSearchParams({ action: 'query', format: 'json', prop: 'imageinfo', iiprop: 'extmetadata', titles: batch.map((t) => `File:${t}`).join('|') });
    const json = await (await politeFetch(`${COMMONS_API}?${params}`)).json();
    for (const page of Object.values(json?.query?.pages ?? {})) {
      const ext = page.imageinfo?.[0]?.extmetadata;
      if (ext) out.set(String(page.title).replace(/^File:/, ''), ext);
    }
  }
  return out;
}

/**
 * The SVG text of a Commons file (Special:FilePath redirects to the original), at most 512 KB. Test it with
 * `isSafeSvg` and upload `svgUploadBytes(text)`, never the raw response.
 */
export async function fetchSvg(title) {
  const res = await politeFetch(`https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(title)}`);
  if (Number(res.headers.get('content-length')) > MAX_SVG_BYTES) throw new Error(`${title}: larger than ${MAX_SVG_BYTES} bytes`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_SVG_BYTES) throw new Error(`${title}: larger than ${MAX_SVG_BYTES} bytes`);
  return buf.toString('utf8');
}
