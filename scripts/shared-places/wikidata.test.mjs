import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  acceptLicence,
  creditsEntry,
  expandSvgEntities,
  isSafeSvg,
  parseWikidataResults,
  pickAvatar,
  stripHtml,
  svgUploadBytes,
  wikidataLookup,
  wikidataQuery,
  withWikidata,
} from './wikidata.logic.mjs';

const ext = (short, extra = {}) => ({
  LicenseShortName: { value: short },
  LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0' },
  Artist: { value: '<a href="//commons.wikimedia.org/wiki/User:X">Jane &amp; Co</a>' },
  ...extra,
});

test('acceptLicence: only PD, CC0, CC BY, CC BY-SA', () => {
  for (const l of ['Public domain', 'PD-old-70', 'CC0 1.0', 'CC BY 4.0', 'CC BY-SA 3.0', 'CC-BY-SA-4.0']) {
    assert.equal(acceptLicence(ext(l)).ok, true, l);
  }
  for (const l of ['CC BY-NC 4.0', 'CC BY-ND 2.0', 'CC BY-NC-SA 3.0', 'GFDL', 'All rights reserved', '']) {
    assert.equal(acceptLicence(ext(l)).ok, false, l);
  }
  assert.deepEqual(acceptLicence(ext('CC BY-SA 4.0')), { ok: true, author: 'Jane & Co', licence: 'CC BY-SA 4.0' });
  assert.equal(acceptLicence({}).ok, false);
});

test('acceptLicence: attribution licences need an author', () => {
  assert.equal(acceptLicence(ext('CC BY 4.0', { Artist: { value: '' } })).ok, false);
  assert.equal(acceptLicence(ext('Public domain', { Artist: { value: '' } })).ok, true);
});

test('creditsEntry: exact shape, HTML stripped, source is the Commons file page', () => {
  assert.deepEqual(creditsEntry(ext('CC BY-SA 4.0'), 'File:Wappen Elm.svg'), {
    author: 'Jane & Co',
    licence: 'CC BY-SA 4.0',
    licenceUrl: 'https://creativecommons.org/licenses/by-sa/4.0',
    source: 'https://commons.wikimedia.org/wiki/File:Wappen_Elm.svg',
  });
});

test('creditsEntry: licenceUrl is always present', () => {
  const e = creditsEntry({ LicenseShortName: { value: 'Public domain' } }, 'Flag.svg');
  assert.ok(e.licenceUrl.startsWith('https://'));
  assert.equal(e.source, 'https://commons.wikimedia.org/wiki/File:Flag.svg');
  assert.deepEqual(Object.keys(e).sort(), ['author', 'licence', 'licenceUrl', 'source']);
});

test('stripHtml', () => {
  assert.equal(stripHtml('<b>A</b> &lt;x&gt;&nbsp;&#39;y&#39;\n z'), "A <x> 'y' z");
});

test('isSafeSvg accepts a plain svg and internal references', () => {
  assert.equal(isSafeSvg('<svg xmlns="http://www.w3.org/2000/svg"><defs><path id="a" d="M0 0"/></defs><use xlink:href="#a"/></svg>'), true);
});

test('isSafeSvg rejects scripts, handlers, external refs and friends, case-insensitively', () => {
  const bad = [
    '<svg onload="x()"/>',
    '<svg><rect ONCLICK = "x()"/></svg>',
    '<svg><SCRIPT>1</SCRIPT></svg>',
    '<svg><foreignObject/></svg>',
    '<svg><FOREIGNOBJECT/></svg>',
    '<svg><use xlink:href="https://evil/x.svg#a"/></svg>',
    '<svg><a HREF="javascript:alert(1)"/></svg>',
    '<svg><image href="data:image/png;base64,AAAA"/></svg>',
    '<!DOCTYPE svg [<!ENTITY x "y">]><svg/>',
    '<!doctype svg [<!entity x "y">]><svg/>',
    '<svg><IFRAME src="x"/></svg>',
    '<svg><Embed src="x"/></svg>',
    '<svg><OBJECT data="x"/></svg>',
    '<svg><rect style="fill:url(JavaScript:x)"/></svg>',
    '<svg><rect style="background:url(data:image/png;base64,AA)"/></svg>',
    '<?xml-stylesheet href="#s"?><svg/>',
    '<?XML-STYLESHEET href="#s"?><svg/>',
  ];
  for (const s of bad) assert.equal(isSafeSvg(s), false, s);
});

test('isSafeSvg: an attribute that merely contains «on» is fine', () => {
  assert.equal(isSafeSvg('<svg><path id="button" d="M0 0" data-lesson="1"/></svg>'), true);
});

test('wikidataQuery: SPARQL for one property and its ids', () => {
  const q = wikidataQuery('P771', ['3382', '3383']);
  assert.match(q, /wdt:P771 \?id/);
  assert.match(q, /"3382" "3383"/);
  assert.match(q, /wdt:P94/);
  assert.match(q, /wdt:P41/);
  assert.throws(() => wikidataQuery('P1', ['1']));
  assert.throws(() => wikidataQuery('P771', ['1" } #']));
  assert.throws(() => wikidataQuery('P771', Array.from({ length: 201 }, (_, i) => String(i))));
});

test('parseWikidataResults: Q-id, id and file names, prefers svg', () => {
  const json = {
    results: {
      bindings: [
        { item: { value: 'http://www.wikidata.org/entity/Q70052' }, id: { value: '1632' }, p94: { value: 'http://commons.wikimedia.org/wiki/Special:FilePath/Wappen%20Elm.png' } },
        { item: { value: 'http://www.wikidata.org/entity/Q70052' }, id: { value: '1632' }, p94: { value: 'http://commons.wikimedia.org/wiki/Special:FilePath/Wappen%20Elm.svg' }, p41: { value: 'http://commons.wikimedia.org/wiki/Special:FilePath/Flag.svg' } },
      ],
    },
  };
  assert.deepEqual(parseWikidataResults(json, 'P771'), [{ qid: 'Q70052', prop: 'P771', id: '1632', coat: 'Wappen Elm.svg', flag: 'Flag.svg' }]);
});

const rows = [
  { okey: 'ch-1632', type: 'city', parentKey: 'ds-ch-1', name: 'Glarus Süd', properties: [{ key: 'bfsNr', value: '1632' }] },
  { okey: 'rg-ch-gl', type: 'region', parentKey: 'ch', name: 'Glarus', properties: [{ key: 'iso3166_2', value: 'CH-GL' }] },
  { okey: 'xx', type: 'city', parentKey: 'ch', name: 'No ids', properties: [] },
];

test('wikidataLookup picks the identifier of the row', () => {
  assert.deepEqual(wikidataLookup(rows[0]), { prop: 'P771', id: '1632' });
  assert.deepEqual(wikidataLookup(rows[1]), { prop: 'P300', id: 'CH-GL' });
  assert.equal(wikidataLookup(rows[2]), undefined);
});

test('withWikidata sets properties.wikidata and leaves the rest unchanged', () => {
  const out = withWikidata(rows, [
    { qid: 'Q70052', prop: 'P771', id: '1632' },
    { qid: 'Q11', prop: 'P300', id: 'CH-GL' },
  ]);
  assert.deepEqual(out[0].properties, [{ key: 'bfsNr', value: '1632' }, { key: 'wikidata', value: 'Q70052' }]);
  assert.deepEqual(out[1].properties.at(-1), { key: 'wikidata', value: 'Q11' });
  assert.deepEqual(out[2], rows[2]);
  assert.deepEqual({ ...out[0], properties: rows[0].properties }, rows[0]);
  assert.equal(rows[0].properties.length, 1, 'input not mutated');
  // replaces an existing wikidata property instead of duplicating
  const again = withWikidata(out, [{ qid: 'Q1', prop: 'P771', id: '1632' }]);
  assert.deepEqual(again[0].properties.filter((p) => p.key === 'wikidata'), [{ key: 'wikidata', value: 'Q1' }]);
});

const wd = (qid) => ({ key: 'wikidata', value: qid });
const tree = [
  { okey: 'co-ch', type: 'country', parentKey: 'co', properties: [wd('Q39')] },
  { okey: 'rg-ch-gl', type: 'region', parentKey: 'co-ch', properties: [wd('Q11')] },
  { okey: 'ds-ch-1', type: 'district', parentKey: 'rg-ch-gl', properties: [] },
  { okey: 'ch-1632', type: 'city', parentKey: 'ds-ch-1', properties: [wd('Q70052')] },
  { okey: 'ch-1', type: 'city', parentKey: 'ds-ch-1', properties: [wd('Q2')] },
  { okey: 'chl-1632-elm', type: 'locality', parentKey: 'ch-1632', properties: [wd('Q5')] },
  { okey: 'chl-1632-x', type: 'locality', parentKey: 'ch-1632', properties: [] },
  { okey: 'co', type: 'continent', parentKey: '', properties: [wd('Q46')] },
];
const parents = new Map(tree.map((r) => [r.okey, r]));
const pics = new Map([
  ['Q39', { flag: 'Flag of Switzerland.svg' }],
  ['Q11', { coat: 'Wappen Glarus.svg' }],
  ['Q70052', { coat: 'Wappen Glarus Sued.svg' }],
  ['Q5', { coat: 'Wappen Elm.svg' }],
  ['Q46', { flag: 'Not used.svg' }],
]);
const byKey = (k) => tree.find((r) => r.okey === k);

test('pickAvatar: a locality uses its own coat of arms, else its municipality\'s', () => {
  assert.deepEqual(pickAvatar(byKey('chl-1632-elm'), pics, parents), { qid: 'Q5', file: 'Wappen Elm.svg' });
  assert.deepEqual(pickAvatar(byKey('chl-1632-x'), pics, parents), { qid: 'Q70052', file: 'Wappen Glarus Sued.svg' });
});

test('pickAvatar: municipality falls back to district, region, then country flag', () => {
  assert.deepEqual(pickAvatar(byKey('ch-1'), pics, parents), { qid: 'Q11', file: 'Wappen Glarus.svg' });
  const noRegion = new Map(pics);
  noRegion.delete('Q11');
  assert.deepEqual(pickAvatar(byKey('ch-1'), noRegion, parents), { qid: 'Q39', file: 'Flag of Switzerland.svg' });
});

test('pickAvatar: a municipality flag is not an avatar; country uses its flag; continent none', () => {
  const flagOnly = new Map([['Q2', { flag: 'Flag.svg' }]]);
  assert.equal(pickAvatar(byKey('ch-1'), flagOnly, parents), undefined);
  assert.deepEqual(pickAvatar(byKey('co-ch'), pics, parents), { qid: 'Q39', file: 'Flag of Switzerland.svg' });
  assert.equal(pickAvatar(byKey('co'), pics, parents), undefined);
});

test('pickAvatar: US states may use their flag', () => {
  const us = [
    { okey: 'co-us', type: 'country', parentKey: '', properties: [wd('Q30')] },
    { okey: 'rg-us-ca', type: 'region', parentKey: 'co-us', properties: [wd('Q99'), { key: 'iso3166_2', value: 'US-CA' }] },
  ];
  const p = new Map([['Q99', { flag: 'Flag of California.svg' }], ['Q30', { flag: 'US.svg' }]]);
  assert.deepEqual(pickAvatar(us[1], p, new Map(us.map((r) => [r.okey, r]))), { qid: 'Q99', file: 'Flag of California.svg' });
});

test('C1: namespace-prefixed and further dangerous elements are rejected', () => {
  const bad = [
    '<svg xmlns:s="http://www.w3.org/2000/svg"><s:script>alert(1)</s:script></svg>',
    '<svg xmlns:s="http://www.w3.org/2000/svg"><S:ForeignObject><body xmlns="http://www.w3.org/1999/xhtml"/></S:ForeignObject></svg>',
    '<svg><handler>x</handler></svg>',
    '<svg><x:listener event="click"/></svg>',
    '<svg><s&#99;ript>alert(1)</s&#99;ript></svg>',
    '<svg><![CDATA[<scr]]><![CDATA[ipt>alert(1)</script]]></svg>',
    '<svg o&#110;load="x"/>',
    '<svg/onload=alert(1)>',
    '<svg><rect fill="red"onclick="x"/></svg>',
    '<svg><use href=http://e/x /></svg>',
    '<svg><use href = \'http://e/x\'/></svg>',
    '<svg><use xlink:href=" http://e/x"/></svg>',
    '<svg><use HREF="http://e"/></svg>',
    '<svg xmlns:x="http://www.w3.org/1999/xlink"><use x:href="http://e/x"/></svg>',
    '<svg><feImage href="//e/x"/></svg>',
    '<svg><style>@\\69mport "http://e/x.css";</style></svg>',
    '<svg><style>rect{fill:u\\72l(http://e/x)}</style></svg>',
    '<svg style="background:url(//e/x)"/>',
    '<svg><rect style="fill:url( http://e/x)"/></svg>',
  ];
  for (const s of bad) assert.equal(isSafeSvg(s), false, s);
});

test('I4: set/animate that target href or handlers are rejected, character references decoded', () => {
  const bad = [
    '<svg><a href="#x"><set attributeName="href" to="https://evil"/></a></svg>',
    '<svg><a href="#x"><set attributeName="hr&#101;f" to="https://evil"/></a></svg>',
    '<svg><a href="#x"><set attributeName="xlink:href" to="java&#115;cript:alert(1)"/></a></svg>',
    '<svg><a href="#x"><animate attributeName="href" values="https://evil"/></a></svg>',
    '<svg><a href="#x"><ANIMATE attributeName="&#x68;ref" to="x"/></a></svg>',
    '<svg><a href="#x"><animate attributeName="href" to="java&#x73;cript:1"/></a></svg>',
    '<svg><rect><set attributeName="onclick" to="x()"/></rect></svg>',
  ];
  for (const s of bad) assert.equal(isSafeSvg(s), false, s);
  assert.equal(isSafeSvg('<svg><rect><animate attributeName="opacity" from="0" to="1" dur="1s"/></rect></svg>'), true);
});

test('I5: UTF-16 / NUL / replacement characters / non-markup start / oversize are rejected, a BOM is fine', () => {
  const utf16 = Buffer.from('<svg onload="x"/>', 'utf16le');
  assert.equal(isSafeSvg(utf16.toString('latin1')), false);
  assert.equal(isSafeSvg(utf16.toString('utf8')), false);
  assert.equal(isSafeSvg('<\0s\0v\0g\0/>\0'), false);
  assert.equal(isSafeSvg('<svg>\uFFFD</svg>'), false);
  assert.equal(isSafeSvg('hello <svg/>'), false);
  assert.equal(isSafeSvg('\uFEFF<svg xmlns="http://www.w3.org/2000/svg"/>'), true);
  assert.equal(isSafeSvg('\uFEFF<svg onload="x"/>'), false);
  assert.equal(isSafeSvg(`<svg>${'a'.repeat(513 * 1024)}</svg>`), false);
  assert.equal(svgUploadBytes('<svg/>').equals(Buffer.from('<svg/>', 'utf8')), true);
});

test('M2: a DOCTYPE with an internal subset, SYSTEM or PUBLIC is rejected; a plain one is fine', () => {
  assert.equal(isSafeSvg('<?xml version="1.0"?><!DOCTYPE svg [ <!ELEMENT svg ANY> ]><svg/>'), false);
  assert.equal(isSafeSvg('<!DOCTYPE svg SYSTEM "http://e/x.dtd"><svg/>'), false);
  assert.equal(isSafeSvg('<!doctype svg public "-//W3C//DTD SVG 1.1//EN" "x"><svg/>'), false);
  assert.equal(isSafeSvg('<!DOCTYPE svg><svg/>'), true);
});

test('M7: only .svg files are avatars', () => {
  const only = new Map([['Q70052', { coat: 'Wappen.png' }], ['Q11', { coat: 'Wappen Glarus.SVG' }]]);
  assert.deepEqual(pickAvatar(byKey('ch-1632'), only, parents), { qid: 'Q11', file: 'Wappen Glarus.SVG' });
  const json = { results: { bindings: [{ item: { value: 'http://www.wikidata.org/entity/Q1' }, id: { value: '1' }, p94: { value: 'http://commons.wikimedia.org/wiki/Special:FilePath/A.png' } }] } };
  assert.deepEqual(parseWikidataResults(json, 'P771'), [{ qid: 'Q1', prop: 'P771', id: '1' }]);
});

test('M4: a public domain file without Artist takes Credit, else an empty author, never «Unknown»', () => {
  const pd = { LicenseShortName: { value: 'Public domain' } };
  assert.equal(creditsEntry({ ...pd, Credit: { value: '<b>Own work</b>' } }, 'A.svg').author, 'Own work');
  assert.equal(creditsEntry(pd, 'A.svg').author, '');
  assert.equal(acceptLicence({ LicenseShortName: { value: 'CC BY 4.0' }, LicenseUrl: { value: 'https://creativecommons.org/licenses/by/4.0' } }).ok, false);
});

test('M6: the licenceUrl must be https; creditsEntry throws for a refused file', () => {
  const by = (url) => ({ LicenseShortName: { value: 'CC BY 4.0' }, Artist: { value: 'A' }, LicenseUrl: { value: url } });
  assert.equal(acceptLicence(by('https://creativecommons.org/licenses/by/4.0/')).ok, true);
  assert.equal(acceptLicence(by('http://creativecommons.org/licenses/by/4.0/')).ok, true, 'upgraded to https');
  assert.equal(creditsEntry(by('http://creativecommons.org/licenses/by/4.0/'), 'A.svg').licenceUrl, 'https://creativecommons.org/licenses/by/4.0/');
  for (const u of ['', 'x', 'javascript:alert(1)', 'http://example.org/l']) assert.equal(acceptLicence(by(u)).ok, false, u);
  assert.throws(() => creditsEntry(by('x'), 'A.svg'));
  assert.throws(() => creditsEntry({ LicenseShortName: { value: 'CC BY-NC 4.0' }, Artist: { value: 'A' }, LicenseUrl: { value: 'https://x' } }, 'A.svg'));
});

test('round 2: non-ASCII namespace prefixes and a quoted «>» do not hide elements', () => {
  const bad = [
    '<svg xmlns:é="http://www.w3.org/2000/svg"><é:script>alert(1)</é:script></svg>',
    '<svg xmlns:é="http://www.w3.org/2000/svg"><é:foreignObject/></svg>',
    '<svg><a href="#x"><é:set attributeName="é:href" to="https://evil.example/"/></a></svg>',
    '<svg><use é:href="https://evil.example/x"/></svg>',
    '<svg><a href="#x"><set x=">" attributeName="href" to="https://evil.example/"/></a></svg>',
    "<svg><a href=\"#x\"><animate x='>' attributeName=\"href\" to=\"https://evil.example/\"/></a></svg>",
  ];
  for (const s of bad) assert.equal(isSafeSvg(s), false, s);
});

// ---- standard doctypes and Illustrator entities -------------------------------------------------------------------

const SVG11 = '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">';
const SVG10_HEAD = '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.0//EN"    "http://www.w3.org/TR/2001/REC-SVG-20010904/DTD/svg10.dtd" [';
const subset = (decls) => `<?xml version="1.0"?>\n${SVG10_HEAD}\n${decls}\n]>\n<svg xmlns="&ns_svg;" xmlns:xlink="&ns_xlink;"><rect/></svg>`;

test('isSafeSvg accepts exactly the W3C SVG 1.0 / 1.1 doctypes without a subset', () => {
  assert.equal(isSafeSvg(`<?xml version="1.0"?>\n${SVG11}\n<svg xmlns="http://www.w3.org/2000/svg"/>`), true);
  assert.equal(isSafeSvg('<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.0//EN" "http://www.w3.org/TR/2001/REC-SVG-20010904/DTD/svg10.dtd"><svg/>'), true);
  assert.equal(isSafeSvg('<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.2//EN" "http://www.w3.org/x.dtd"><svg/>'), false);
  assert.equal(isSafeSvg('<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://evil.example/svg11.dtd"><svg/>'), false);
  assert.equal(isSafeSvg('<!DOCTYPE svg SYSTEM "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg/>'), false);
  assert.equal(isSafeSvg(subset('<!ENTITY ns_svg "http://www.w3.org/2000/svg">')), false); // a subset is never accepted as is
});

test('expandSvgEntities inlines Illustrator ns_ entities; the result passes isSafeSvg', () => {
  const raw = subset('\t<!ENTITY ns_flows "http://ns.adobe.com/Flows/1.0/">\n\t<!ENTITY ns_svg "http://www.w3.org/2000/svg">\n\t<!ENTITY ns_xlink "http://www.w3.org/1999/xlink">');
  const out = expandSvgEntities(raw);
  assert.equal(out, '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><rect/></svg>');
  assert.equal(isSafeSvg(out), true);
  assert.equal(svgUploadBytes(out).toString('utf8'), out);
  const plain = '<svg xmlns="http://www.w3.org/2000/svg"/>';
  assert.equal(expandSvgEntities(plain), plain);
  assert.equal(expandSvgEntities(`${SVG11}<svg/>`), `${SVG11}<svg/>`);
});

test('expandSvgEntities refuses everything but literal entities; dangerous values fail after expansion', () => {
  // an entity that smuggles markup in is refused (its literal may not hold «<»; spelled without one it is caught after expansion)
  assert.equal(expandSvgEntities(subset('<!ENTITY ns_svg "<script>">')), null);
  const sneaky = expandSvgEntities(`${SVG10_HEAD}<!ENTITY s "script">]><svg xmlns="http://www.w3.org/2000/svg"><&s;>alert(1)</&s;></svg>`);
  assert.equal(isSafeSvg(sneaky), false);
  const js = expandSvgEntities(`${SVG10_HEAD}<!ENTITY j "javascript:alert(1)">]><svg><a href="&j;"/></svg>`);
  assert.equal(isSafeSvg(js), false);
  for (const bad of [
    '<!ENTITY % p "x">', // parameter entity
    '<!ENTITY ns_svg SYSTEM "http://evil/x">', // external entity
    '<!ENTITY a "b">\n<!ENTITY ns_svg "&a;">', // nested reference
    '<!ENTITY ns_svg \'single\'>',
    '<!ENTITY ns_svg "x">\n<!ELEMENT svg ANY>',
    '<!-- comment -->',
    '',
    `<!ENTITY ns_svg "${'x'.repeat(201)}">`,
    Array.from({ length: 51 }, (_, i) => `<!ENTITY e${i} "v">`).join('\n'),
    '<!ENTITY ns_svg "a">\n<!ENTITY ns_svg "b">',
  ]) assert.equal(expandSvgEntities(subset(bad)), null, bad);
  assert.equal(expandSvgEntities('<!DOCTYPE svg [ ]><svg/>'), null); // a subset with no entities
  assert.equal(expandSvgEntities('<!DOCTYPE svg SYSTEM "http://evil/x.dtd" [<!ENTITY a "b">]><svg/>'), null);
  assert.equal(expandSvgEntities(`${SVG11}${SVG11}<svg/>`), null);
});
