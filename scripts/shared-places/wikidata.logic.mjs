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
const better = (cur, next) => (!cur ? next : /\.svg$/i.test(cur) || !/\.svg$/i.test(next ?? '') ? cur : next);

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

/** Only public domain, CC0, CC BY and CC BY-SA (no NC / ND); attribution licences need an author. */
export function acceptLicence(extmetadata) {
  const licence = meta(extmetadata, 'LicenseShortName') || meta(extmetadata, 'License');
  const author = stripHtml(meta(extmetadata, 'Artist'));
  const pd = PD.test(licence);
  const ok = pd || (CC_BY.test(licence) && author !== '');
  return { ok, author: author || (ok ? 'Unknown' : ''), licence };
}

const FALLBACK_LICENCE_URL = { pd: 'https://creativecommons.org/publicdomain/mark/1.0/', cc0: 'https://creativecommons.org/publicdomain/zero/1.0/' };

/** The entry of `general/wikimedia/credits.json` for one picture (the shape PlaceCreditsService reads). */
export function creditsEntry(extmetadata, fileTitle) {
  const { author, licence } = acceptLicence(extmetadata);
  const name = String(fileTitle).replace(/^File:/i, '').replace(/ /g, '_');
  const source = `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(name)}`;
  const kind = /^cc0|^cc[ -]zero/i.test(licence) ? 'cc0' : PD.test(licence) ? 'pd' : undefined;
  const licenceUrl = meta(extmetadata, 'LicenseUrl') || (kind ? FALLBACK_LICENCE_URL[kind] : source);
  return { author, licence, licenceUrl, source };
}

// ---- SVG safety ----------------------------------------------------------------------------------------------

const DENY = [/<script/i, /<foreignobject/i, /<!entity/i, /<iframe/i, /<embed/i, /<object/i, /javascript:/i, /data:/i, /<\?xml-stylesheet/i, /@import/i];

/** Conservative deny-list; a rejected file falls back to the next level. No sanitiser, nothing is rewritten. */
export function isSafeSvg(text) {
  const s = String(text);
  if (DENY.some((re) => re.test(s))) return false;
  if (/[\s"'/]on[a-z]+\s*=/i.test(s)) return false; // event handler attribute
  for (const m of s.matchAll(/(?:xlink:)?href\s*=\s*(["'])(.*?)\1/gis)) if (!m[2].trim().startsWith('#')) return false;
  for (const m of s.matchAll(/url\(\s*(["']?)\s*([^)]*)/gi)) if (!m[2].startsWith('#')) return false; // external CSS reference
  return true;
}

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
  const own = qid ? pictures.get(qid) : undefined;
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
