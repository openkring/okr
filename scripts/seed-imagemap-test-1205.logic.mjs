/**
 * Planning logic of the spec 1.205 seed (image map section, test page). Pure: no Firestore, no Storage,
 * tested by seed-imagemap-test-1205.test.mjs.
 *
 * The page holds exactly the two reference cases of the spec, built from the public data of
 * miete.boldern-tilia.ch (copied for this test page only):
 *   1. «Haus A» (/angebot/): the house drawing, one polygon per flat, the flat table on the right;
 *   2. «Virtueller Aussichtsturm» (/virtueller_aussichtsturm/, Pano2VR tour): the aerial photo, one point
 *      per flat, the view from that flat replaces the image.
 */

export const TENANT = 'kring';
export const PAGE_ID = 'imagemap-test';
export const SUB_MENU = 'tests-demos';
export const ROW_MENU = 'imagemap-test';
export const ROOT_MENU = `main_${TENANT}`;
export const STORAGE_DIR = `tenant/${TENANT}/test/imagemap`;
export const SECTION_TYPE_CATEGORY = 'section_type';
export const SECTION_TYPE_ITEM = { name: 'imagemap', icon: 'map' };

const BUTTON_NONE = 4; // ButtonAction.None
const IMAGE_TYPE_IMAGE = 0; // ImageType.Image
const COLOR_PRIMARY = 0; // ColorIonic.Primary
const VIEW_POSITION_TOP = 1; // ViewPosition.Top

/** The files the page needs in Storage: [local file name, content type]. */
export const ASSETS = [
  ['haus-a.png', 'image/png'],
  ['aussichtsturm.jpg', 'image/jpeg'],
  ...['A202', 'B202', 'C201', 'F202', 'G102', 'G202'].map((f) => [`view-${f}.jpg`, 'image/jpeg']),
  ...['A001', 'A002', 'A101', 'A102', 'A103', 'A201', 'A202', 'A203'].map((f) => [`grundriss-${f}.pdf`, 'application/pdf']),
];

export const storagePath = (file) => `${STORAGE_DIR}/${file}`;

const image = (file, altText) => ({
  label: '', type: IMAGE_TYPE_IMAGE, url: storagePath(file), actionUrl: '', altText, overlay: '', documentKey: '', credit: 'Boldern Tilia',
});

const noAction = () => ({ type: BUTTON_NONE, url: '', altText: '' });

/** Pixel points on the 2400 × 980 drawing → percent coordinates. */
const pct = (points) => points.map((v, i) => Math.round((i % 2 === 0 ? (v + 960) / 2400 : v / 980) * 10000) / 100);

/** «Haus A», table copied from the TablePress table of /angebot/ (2026-12-08). Polygons drawn on the drawing. */
const FLATS = [
  { id: 'A001', zimmer: '4.5', lage: 'West', etage: 'EG', nwf: '130.7', loggia: '23.4', keller: '40.7', netto: '', nk: '', brutto: 'vermietet', moebel: '3arDoTzq3oMEPHqxc', poly: [30, 470, 390, 530, 390, 638, 30, 560] },
  { id: 'A002', zimmer: '3.5', lage: 'Ost', etage: 'EG', nwf: '109.2', loggia: '23.4', keller: '8.2', netto: "CHF 3'490", nk: 'CHF 410', brutto: "CHF 3'900", moebel: 'QNQR74AoMeY5cyARR', poly: [595, 610, 885, 665, 1250, 735, 1190, 950, 815, 815, 595, 700] },
  { id: 'A101', zimmer: '3.5', lage: 'West', etage: 'OG', nwf: '97.4', loggia: '16.2', keller: '40.3', netto: '', nk: '', brutto: 'vermietet', moebel: 'KHwExgbWQrTpcuzd6', poly: [30, 390, 390, 430, 390, 530, 30, 470] },
  { id: 'A102', zimmer: '2.5', lage: 'Ost', etage: 'OG', nwf: '80.6', loggia: '16.2', keller: '8.0', netto: '', nk: '', brutto: 'vermietet', moebel: 'mhiA2Epa4wGx4zmQZ', poly: [595, 500, 885, 560, 1250, 560, 1250, 735, 885, 665, 595, 610] },
  { id: 'A103', zimmer: '2.5', lage: 'Mitte', etage: 'OG', nwf: '59.1', loggia: '15.1', keller: '8.0', netto: '', nk: '', brutto: 'vermietet', moebel: 'Lk5MMYgD3tdmgT5RW', poly: [410, 425, 595, 440, 595, 545, 410, 535] },
  { id: 'A201', zimmer: '3.5', lage: 'West', etage: 'DG', nwf: '95.5', loggia: '20.7', keller: '10.5', netto: '', nk: '', brutto: 'vermietet', moebel: 'KcNJXRrMtpMh5tum9', poly: [30, 295, 390, 335, 390, 430, 30, 390] },
  { id: 'A202', zimmer: '3.5', lage: 'Ost', etage: 'DG', nwf: '95.4', loggia: '20.7', keller: '10.8', netto: '', nk: '', brutto: 'vermietet', moebel: 'aRstgnXwLhmjM38gC', poly: [595, 355, 885, 435, 1250, 420, 1250, 560, 885, 560, 595, 500] },
  { id: 'A203', zimmer: '2.5', lage: 'Mitte', etage: 'DG', nwf: '71.0', loggia: '14.5', keller: '8.1', netto: '', nk: '', brutto: 'vermietet', moebel: 'rbxLBDL6ynheQaAi7', poly: [410, 300, 595, 300, 595, 440, 410, 425] },
];

const HAUS_A_COLUMNS = [
  { key: 'label', label: 'Wohnung', type: 'text', advanced: false },
  { key: 'zimmer', label: 'Zimmer', type: 'number', advanced: false },
  { key: 'lage', label: 'Lage', type: 'text', advanced: true },
  { key: 'etage', label: 'Etage', type: 'text', advanced: false },
  { key: 'nwf', label: 'NWF m²', type: 'number', advanced: false },
  { key: 'loggia', label: 'Loggia/Sitzplatz m²', type: 'number', advanced: true },
  { key: 'keller', label: 'Keller m²', type: 'number', advanced: true },
  { key: 'netto', label: 'Nettomiete', type: 'text', advanced: true },
  { key: 'nk', label: 'Nebenkosten', type: 'text', advanced: true },
  { key: 'brutto', label: 'Bruttomiete', type: 'text', advanced: false },
  { key: 'grundriss', label: 'Grundriss', type: 'download', advanced: false },
  { key: 'moebel', label: 'Möblieren', type: 'link', advanced: true },
];

/** Pano2VR hotspots of the aerial (pan/tilt on a flat 180° image) and the shot date of each view. */
const VIEWS = [
  { id: 'A202', pan: -41.13, tilt: 24.94, house: 'Haus A' },
  { id: 'B202', pan: -10.51, tilt: 24.06, house: 'Haus B' },
  { id: 'C201', pan: 25.56, tilt: 22.73, house: 'Haus C' },
  { id: 'F202', pan: -45.66, tilt: 8.9, house: 'Haus F' },
  { id: 'G102', pan: -6.91, tilt: 0.78, house: 'Haus G' },
  { id: 'G202', pan: -9.48, tilt: 4.31, house: 'Haus G' },
];

/** pan/tilt in degrees → percent of the 2218 × 1247 aerial (hfov 180°, same scale vertically). */
export function panTiltToPct(pan, tilt) {
  const k = 2218 / 180;
  return [Math.round((50 - pan / 1.8) * 100) / 100, Math.round(((623.5 - tilt * k) / 1247) * 10000) / 100];
}

const sectionBase = (id, title, subTitle) => ({
  tenants: [TENANT], isArchived: false, state: 'published', type: 'imagemap',
  name: id, index: `n:${id} t:imagemap`, title, subTitle, notes: 'Testdaten (spec 1.205), kopiert von miete.boldern-tilia.ch', tags: '',
  color: COLOR_PRIMARY, colSize: '12', roleNeeded: 'registered',
  content: { htmlContent: '<p></p>', colSize: 3, position: VIEW_POSITION_TOP },
});

const markerDefaults = {
  markerIcon: 'location', markerSize: 'M', markerColor: COLOR_PRIMARY, showLabels: false,
  highlightColor: COLOR_PRIMARY, highlightOpacity: 0.5,
};

export function hausASection() {
  return {
    ...sectionBase('imagemap-test-haus-a', 'Haus A', 'Bezug per 16. Oktober 2026'),
    properties: {
      image: image('haus-a.png', 'Haus A: Ansicht und Situationsplan'),
      areas: FLATS.map((f) => ({
        id: f.id.toLowerCase(), label: f.id, shape: 'polygon', coords: pct(f.poly), icon: '', action: noAction(), caption: '',
        values: {
          zimmer: f.zimmer, lage: f.lage, etage: f.etage, nwf: f.nwf, loggia: f.loggia, keller: f.keller,
          netto: f.netto, nk: f.nk, brutto: f.brutto, grundriss: storagePath(`grundriss-${f.id}.pdf`),
          moebel: `https://app.moebelbogen.ch/plan/${f.moebel}`,
        },
      })),
      panel: 'table', layout: 'side', imageWidth: 45, rowClick: 'select', initial: 'hint',
      hint: 'Fahre über eine Wohnung oder wähle eine Zeile in der Tabelle.',
      columns: HAUS_A_COLUMNS,
      areaVisibility: 'hover', ...markerDefaults, highlightOpacity: 0.4,
    },
  };
}

export function aussichtsturmSection() {
  return {
    ...sectionBase('imagemap-test-aussichtsturm', 'Virtueller Aussichtsturm', 'Wähle eine Wohnung und sieh dir ihre Aussicht an.'),
    properties: {
      image: image('aussichtsturm.jpg', 'Luftbild der Überbauung Boldern Tilia'),
      areas: VIEWS.map((v) => ({
        id: v.id.toLowerCase(), label: v.id, shape: 'point', coords: panTiltToPct(v.pan, v.tilt), icon: '', action: noAction(),
        image: image(`view-${v.id}.jpg`, `Aussicht aus der Wohnung ${v.id}`),
        caption: `Aussicht aus der Wohnung ${v.id} (${v.house}), aufgenommen am 18. Juli 2025`, values: {},
      })),
      panel: 'image', layout: 'replace', imageWidth: 50, rowClick: 'select', initial: 'hint',
      hint: 'Wähle einen Punkt, um die Aussicht aus dieser Wohnung zu sehen.',
      columns: [],
      areaVisibility: 'markers', ...markerDefaults, markerSize: 'L', showLabels: true,
    },
  };
}

export function testPage(sectionIds) {
  return {
    tenants: [TENANT], isArchived: false, isPrivate: true, state: 'published', type: 'content',
    name: 'Bildkarte (Test)', title: 'Bildkarte (Test)', subTitle: '', abstract: '',
    index: `n:Bildkarte (Test) k:${PAGE_ID}`, notes: 'spec 1.205 test page', tags: '', meta: [], blogType: '',
    bannerUrl: '', bannerAltText: '', logoUrl: '', logoAltText: '',
    sections: sectionIds,
  };
}

/** The sub menu «Tests & Demos» in the main menu and its first row. Plain labels: test content, German only. */
export function menuDocs() {
  const base = { tenants: [TENANT], isArchived: false, data: [], description: '', tags: '', roleNeeded: 'registered' };
  return {
    sub: { ...base, name: SUB_MENU, action: 'sub', url: '', icon: 'bulb', label: 'Tests & Demos', menuItems: [ROW_MENU], index: `n:${SUB_MENU} a:sub k:${SUB_MENU}` },
    row: { ...base, name: ROW_MENU, action: 'navigate', url: `/private/${PAGE_ID}/c-contentpage`, icon: 'map', label: 'Bildkarte', menuItems: [], index: `n:${ROW_MENU} a:navigate k:${ROW_MENU}` },
  };
}

const arr = (v) => (Array.isArray(v) ? v : []);

/** The `section_type` category: append the `imagemap` item unless one of that name exists. */
export function planCategory(doc) {
  const items = arr(doc.items);
  if (doc.isArchived === true) return { id: doc.id, action: 'warn', items, reason: 'archived; left alone' };
  if (items.some((i) => i?.name === SECTION_TYPE_ITEM.name)) return { id: doc.id, action: 'skip', items, reason: `lists ${SECTION_TYPE_ITEM.name}` };
  return { id: doc.id, action: 'update', items: [...items, { ...SECTION_TYPE_ITEM }], reason: `append item ${SECTION_TYPE_ITEM.name}` };
}

/** Appends a child name to a parent menu's children unless listed. */
export function planChildren(children, name) {
  const list = arr(children);
  return list.includes(name) ? { action: 'skip', menuItems: list } : { action: 'update', menuItems: [...list, name] };
}

/**
 * `--apply`, `--assets <dir>` (required unless --skip-upload), `--skip-upload`, `--before-release` (skip what a
 * production user would see: the section-picker item and the menu rows).
 */
export function parseArgs(argv) {
  const out = { apply: false, assets: '', skipUpload: false, live: true, picker: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') out.apply = true;
    else if (a === '--skip-upload') out.skipUpload = true;
    else if (a === '--before-release') out.live = false;
    else if (a === '--no-picker') out.picker = false;
    else if (a === '--assets') out.assets = argv[++i] ?? '';
    else return { error: `unknown argument: ${a}` };
  }
  if (!out.skipUpload && !out.assets) return { error: '--assets <dir> is required (or --skip-upload)' };
  return out;
}
