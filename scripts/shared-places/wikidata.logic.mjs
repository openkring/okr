// Wikidata pictures for the shared places (spec 2026-12-14-system-city-locations §8.2). Pure functions: SPARQL text,
// result parsing, licence filter, SVG safety, credits and the avatar fallback chain. wikidata.mjs does the network.

export const WIKIDATA_PROPS = ['P771', 'P439', 'P964', 'P1566', 'P297', 'P300'];
export const BATCH_SIZE = 200;

/** Row property key -> Wikidata property of that identifier (spec §6.3), in order of preference. */
const ID_PROPS = [['bfsNr', 'P771'], ['ags', 'P439'], ['gkz', 'P964'], ['iso3166_2', 'P300'], ['iso3166_1', 'P297'], ['geonameid', 'P1566']];

/** SPARQL for up to 200 ids of one identifier property: item, id, coat of arms (P94), flag (P41). */
export function wikidataQuery(prop, ids) {
  if (!WIKIDATA_PROPS.includes(prop)) throw new RangeError(`unsupported Wikidata property ${prop}`);
  if (ids.length > BATCH_SIZE) throw new RangeError(`at most ${BATCH_SIZE} ids per query, got ${ids.length}`);
  for (const id of ids) if (!/^[A-Za-z0-9.-]+$/.test(String(id))) throw new RangeError(`unsafe id ${JSON.stringify(id)}`);
  const values = ids.map((id) => `"${id}"`).join(' ');
  return `SELECT ?item ?id ?p94 ?p41 WHERE { VALUES ?id { ${values} } ?item wdt:${prop} ?id . OPTIONAL { ?item wdt:P94 ?p94 } OPTIONAL { ?item wdt:P41 ?p41 } }`;
}

/** Splits `ids` into batches of at most 200. */
export function batches(ids, size = BATCH_SIZE) {
  const out = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

const fileName = (url) => {
  if (!url) return undefined;
  const last = String(url).split('/').pop();
  try { return decodeURIComponent(last); } catch { return last; }
};
/** Only SVG files are avatars (PNG and friends are skipped, the next level is taken). */
export const isSvgFile = (name) => /\.svg$/i.test(String(name ?? ''));
const better = (cur, next) => (!isSvgFile(next) ? cur : cur ?? next);

/** SPARQL JSON -> one `{ qid, prop, id, coat?, flag? }` per item and id; an SVG file is preferred over other formats. */
export function parseWikidataResults(json, prop) {
  const byItem = new Map();
  for (const b of json?.results?.bindings ?? []) {
    const qid = b.item?.value?.split('/').pop();
    const id = b.id?.value;
    if (!qid || id === undefined) continue;
    const k = `${qid}|${id}`;
    const e = byItem.get(k) ?? { qid, prop, id };
    const coat = better(e.coat, fileName(b.p94?.value));
    const flag = better(e.flag, fileName(b.p41?.value));
    if (coat) e.coat = coat;
    if (flag) e.flag = flag;
    byItem.set(k, e);
  }
  return [...byItem.values()];
}

/** The identifier of a row for the Wikidata lookup: `{ prop, id }`, or undefined when the row has none. */
export function wikidataLookup(row) {
  for (const [key, prop] of ID_PROPS) {
    const v = row.properties?.find((p) => p.key === key)?.value;
    if (v) return { prop, id: v };
  }
  return undefined;
}

/** Sets `properties.wikidata` from the query results (`{ qid, prop, id }[]`); every other field stays as it was. */
export function withWikidata(rows, results) {
  const byId = new Map(results.map((r) => [`${r.prop}|${r.id}`, r.qid]));
  return rows.map((row) => {
    const look = wikidataLookup(row);
    const qid = look && byId.get(`${look.prop}|${look.id}`);
    if (!qid) return row;
    return { ...row, properties: [...(row.properties ?? []).filter((p) => p.key !== 'wikidata'), { key: 'wikidata', value: qid }] };
  });
}

// ---- licence and credits -------------------------------------------------------------------------------------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Plain text of an HTML snippet (Commons' Artist field). */
export function stripHtml(html) {
  return String(html ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (m, d, h, n) => (d ? String.fromCodePoint(Number(d)) : h ? String.fromCodePoint(parseInt(h, 16)) : ENTITIES[n.toLowerCase()] ?? m))
    .replace(/\s+/g, ' ')
    .trim();
}

const meta = (ext, key) => {
  const v = ext?.[key];
  return String(v && typeof v === 'object' ? v.value ?? '' : v ?? '').trim();
};

const PD = /^(?:public domain|pd(?:[- ]|$)|cc0|cc[ -]zero)/i;
const CC_BY = /^cc[ -]by(?:[ -]sa)?(?:[ -]\d|\s*$)/i;
const FALLBACK_LICENCE_URL = { pd: 'https://creativecommons.org/publicdomain/mark/1.0/', cc0: 'https://creativecommons.org/publicdomain/zero/1.0/' };

/** https URL of the licence: Commons' LicenseUrl (creativecommons.org upgraded to https), else the CC mark for PD / CC0. */
function licenceUrlOf(extmetadata, licence) {
  let url = meta(extmetadata, 'LicenseUrl').replace(/^http:\/\/(?=(?:www\.)?creativecommons\.org\/)/i, 'https://');
  if (!url && PD.test(licence)) url = /^cc0|^cc[ -]zero/i.test(licence) ? FALLBACK_LICENCE_URL.cc0 : FALLBACK_LICENCE_URL.pd;
  return /^https:\/\//i.test(url) ? url : '';
}

/**
 * Only public domain, CC0, CC BY and CC BY-SA (no NC / ND). Attribution licences need an author; the author is the
 * HTML-stripped Artist, else Credit, else '' (public domain only). The licence needs an https licenceUrl.
 */
export function acceptLicence(extmetadata) {
  const licence = meta(extmetadata, 'LicenseShortName') || meta(extmetadata, 'License');
  const author = stripHtml(meta(extmetadata, 'Artist')) || stripHtml(meta(extmetadata, 'Credit'));
  const licenceOk = PD.test(licence) || (CC_BY.test(licence) && author !== '');
  return { ok: licenceOk && licenceUrlOf(extmetadata, licence) !== '', author, licence };
}

/** The entry of `general/wikimedia/credits.json` for one picture (the shape PlaceCreditsService reads). Throws for a file acceptLicence refuses. */
export function creditsEntry(extmetadata, fileTitle) {
  const { ok, author, licence } = acceptLicence(extmetadata);
  if (!ok) throw new Error(`licence not accepted for ${fileTitle}: ${licence || '(none)'}`);
  const name = String(fileTitle).replace(/^File:/i, '').replace(/ /g, '_');
  return {
    author,
    licence,
    licenceUrl: licenceUrlOf(extmetadata, licence),
    source: `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(name)}`,
  };
}

// ---- SVG safety ----------------------------------------------------------------------------------------------

export const MAX_SVG_BYTES = 512 * 1024;

const ELEMENTS = /<(?:[^\s<>/:="']+:)?(?:script|foreignobject|iframe|embed|object|handler|listener)\b/i; // also namespace-prefixed
const DENY = [/<!entity/i, /javascript:/i, /data:/i, /<\?xml-stylesheet/i, /@import/i, /<!doctype[^>]*(?:\[|\bsystem\b|\bpublic\b)/i, /\\[0-9a-f]/i /* CSS escapes */];

/** Numeric and hex character references decoded, so `java&#115;cript:` and `s&#99;ript` are seen as what they are. */
const decodeRefs = (s) => s.replace(/&#(?:x([0-9a-f]+)|(\d+));?/gi, (m, h, d) => {
  const n = h ? parseInt(h, 16) : Number(d);
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
});

/** Public identifiers of the W3C SVG 1.0 and 1.1 DTDs, with their w3.org system literal. */
const SVG_PUBLIC_IDS = ['-//W3C//DTD SVG 1.0//EN', '-//W3C//DTD SVG 1.1//EN'];
const DOCTYPE_EXTERNAL = `PUBLIC\\s+"(?:${SVG_PUBLIC_IDS.map((x) => x.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|')})"\\s+"https?://www\\.w3\\.org/[^"<>\\[\\]]*"`;
/** `<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/…">` exactly: no internal subset. */
const STANDARD_DOCTYPE = new RegExp(`<!DOCTYPE\\s+svg\\s+${DOCTYPE_EXTERNAL}\\s*>`, 'i');
/** A doctype with an internal subset; the external id, when present, must be the W3C SVG one. */
const SUBSET_DOCTYPE = new RegExp(`<!DOCTYPE\\s+svg(?:\\s+${DOCTYPE_EXTERNAL})?\\s*\\[([\\s\\S]*?)\\]\\s*>`, 'i');
const ENTITY_DECL = /^\s*<!ENTITY\s+([A-Za-z_][A-Za-z0-9_.-]*)\s+"([^"]*)"\s*>/;
export const MAX_ENTITIES = 50;
export const MAX_ENTITY_LENGTH = 200;

/**
 * Inlines the internal-subset entities of an SVG (Illustrator's `<!ENTITY ns_svg "http://www.w3.org/2000/svg">`) and
 * drops the doctype. Accepted only when the subset holds nothing but `<!ENTITY name "literal">` declarations (at most
 * 50, literals of at most 200 characters without `& < " ' %`), so the expansion is a single literal substitution:
 * no parameter, external or nested entity. A file without an internal subset is returned unchanged. Anything else
 * returns null (reject). The result must still pass the full `isSafeSvg`, and that result is what gets uploaded.
 */
export function expandSvgEntities(text) {
  if (typeof text !== 'string') return null;
  const doctypes = text.match(/<!doctype/gi) ?? [];
  if (!doctypes.length) return text;
  if (doctypes.length > 1) return null;
  const at = text.search(/<!doctype/i);
  const rest = text.slice(at);
  if (!/^<!doctype[^>[]*\[/i.test(rest)) return text; // no internal subset: isSafeSvg judges the doctype
  const m = SUBSET_DOCTYPE.exec(rest);
  if (!m || m.index !== 0) return null;
  let subset = m[1];
  const entities = new Map();
  while (subset.trim()) {
    const d = ENTITY_DECL.exec(subset);
    if (!d) return null;
    const [whole, name, literal] = d;
    if (/[&<"'%]/.test(literal) || literal.length > MAX_ENTITY_LENGTH || entities.has(name)) return null;
    entities.set(name, literal);
    if (entities.size > MAX_ENTITIES) return null;
    subset = subset.slice(whole.length);
  }
  if (!entities.size) return null;
  const body = text.slice(0, at) + text.slice(at + m[0].length).replace(/^\s+/, ''); // the doctype and the whitespace after it
  return body.replace(/&([A-Za-z_][A-Za-z0-9_.-]*);/g, (ref, name) => (entities.has(name) ? entities.get(name) : ref));
}

/**
 * Conservative deny-list; a rejected file falls back to the next level. Nothing is rewritten, so the upload step must
 * store exactly the text tested here: `svgUploadBytes(text)` (the tested string re-encoded as UTF-8), never the
 * original buffer, whose encoding (UTF-16, BOM, NUL padding) may differ from what was checked.
 */
export function isSafeSvg(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_SVG_BYTES) return false;
  if (text.includes('\0') || text.includes('\uFFFD')) return false; // UTF-16 / binary mangled by decoding
  if (!text.replace(/^\uFEFF/, '').startsWith('<')) return false;
  // the W3C SVG 1.0 / 1.1 doctype (no internal subset) is harmless; every other doctype still meets the deny-list
  const original = text.replace(STANDARD_DOCTYPE, '');
  // look at the decoded text as well, and at CDATA sections joined together
  const decoded = decodeRefs(original).replace(/\]\]>\s*<!\[CDATA\[/g, '');
  for (const s of [original, decoded]) {
    if (ELEMENTS.test(s) || DENY.some((re) => re.test(s))) return false;
    if (/[\s"'/]on[a-z]+\s*=/i.test(s)) return false; // event handler attribute
    for (const m of s.matchAll(/href\s*=\s*(?:(["'])(.*?)\1|([^\s>]*))/gis)) if (!(m[2] ?? m[3] ?? '').trim().startsWith('#')) return false;
    for (const m of s.matchAll(/url\(\s*(["']?)\s*([^)]*)/gi)) if (!m[2].startsWith('#')) return false; // external CSS reference
    // an animation that sets an href (or an event handler) from outside
    for (const m of s.matchAll(/<(?:[^\s<>/:="']+:)?(?:set|animate\w*)\b(?:"[^"]*"|'[^']*'|[^>"'])*?attributeName\s*=\s*["']?\s*(?:[^\s<>/:="']+:)?(href|on[a-z]+)/gi)) if (m[1]) return false;
  }
  if (/<!\[CDATA\[[^\]]*</i.test(decoded)) return false; // markup hidden in a CDATA section
  return true;
}

/** The bytes to upload for an SVG that passed `isSafeSvg`: exactly the tested string, UTF-8 encoded. */
export const svgUploadBytes = (text) => Buffer.from(text, 'utf8');

// ---- avatar fallback chain (spec §8.2) -----------------------------------------------------------------------

/**
 * The picture of a place: `{ qid, file }` where `qid` names the place the picture belongs to (it is stored as
 * `general/wikimedia/<qid>.svg`). `pictures`: Map<qid, { coat?, flag? }> of already licence-checked, safe files.
 * `parents`: Map<okey, row>. Locality -> own coat, else its municipality's; municipality / city and district -> own
 * coat, else the parent's picture; region -> coat (US states: flag too), else the country flag; country -> flag;
 * continent -> none.
 */
export function pickAvatar(row, pictures, parents, depth = 0) {
  if (!row || row.type === 'continent' || depth > 10) return undefined;
  const qid = row.properties?.find((p) => p.key === 'wikidata')?.value;
  const pic = qid ? pictures.get(qid) : undefined;
  const own = pic && { coat: isSvgFile(pic.coat) ? pic.coat : undefined, flag: isSvgFile(pic.flag) ? pic.flag : undefined };
  const parent = () => pickAvatar(parents.get(row.parentKey), pictures, parents, depth + 1);
  switch (row.type) {
    case 'country':
      return own?.flag ? { qid, file: own.flag } : undefined;
    case 'region': {
      const us = row.properties?.some((p) => p.key === 'iso3166_2' && p.value.startsWith('US-'));
      const file = own?.coat ?? (us ? own?.flag : undefined);
      return file ? { qid, file } : parent();
    }
    default:
      return own?.coat ? { qid, file: own.coat } : parent();
  }
}
