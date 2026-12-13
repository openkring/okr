/**
 * Planning logic of the before/after demo seed. Pure: no Firestore, no Storage, tested by
 * seed-before-after-demo.test.mjs.
 *
 * The demo page holds one article that shows the landslide of Blatten (Lötschental, 28 May 2025) twice: once in a
 * before/after block with a horizontal and once with a vertical slider, so both orientations can be tried.
 */

export const TENANT = 'kring';
export const PAGE_ID = 'before-after-demo';
export const SECTION_ID = 'before-after-demo';
export const SUB_MENU = 'tests-demos';
export const ROW_MENU = 'before-after-demo';
export const ROOT_MENU = `main_${TENANT}`;
export const STORAGE_DIR = `tenant/${TENANT}/test/before-after`;

/**
 * What an earlier run of this seed wrote while before/after was a section type of its own (2026-12-13): the two
 * sections and the section icon. Removed on --apply.
 */
export const OBSOLETE_SECTIONS = ['before-after-demo-horizontal', 'before-after-demo-vertical'];
export const OBSOLETE_ICON_PATH = 'logo/section/before-after.svg';

const IMAGE_TYPE_IMAGE = 0; // ImageType.Image
const COLOR_PRIMARY = 0; // ColorIonic.Primary
const VIEW_POSITION_TOP = 1; // ViewPosition.Top

/** The files the page needs in Storage: [local file name, content type]. */
export const ASSETS = [
  ['blatten-before.png', 'image/png'],
  ['blatten-after.png', 'image/png'],
];

export const storagePath = (file) => `${STORAGE_DIR}/${file}`;

const image = (file, altText) => ({
  label: '', type: IMAGE_TYPE_IMAGE, url: storagePath(file), actionUrl: '', altText, overlay: '', documentKey: '', credit: '',
});

const text = (id, html) => ({ id, type: 'text', html });

const blatten = (id, orientation, start) => ({
  id, type: 'before-after', orientation, start,
  before: image('blatten-before.png', 'Blatten im Lötschental vor dem Bergsturz'),
  after: image('blatten-after.png', 'Blatten im Lötschental nach dem Bergsturz vom 28. Mai 2025'),
  beforeLabel: 'Vorher',
  afterLabel: 'Nachher',
});

/** The blocks of the article: a horizontal and a vertical slider, each with a line on how to use it. */
export function demoBlocks() {
  return [
    text('intro', '<p>Am 28. Mai 2025 hat ein Bergsturz das Dorf Blatten im Lötschental verschüttet.</p>'),
    text('horizontal-hint', '<p><strong>Waagrecht:</strong> Zieh den Schieber nach links oder rechts.</p>'),
    blatten('horizontal', 'horizontal', 50),
    text('vertical-hint', '<p><strong>Senkrecht:</strong> Zieh den Schieber nach oben oder unten.</p>'),
    blatten('vertical', 'vertical', 40),
  ];
}

/** The article (fields of createSection('article')), `okey` left out: it is the doc id. */
export function demoArticle(date) {
  const name = SECTION_ID;
  return {
    tenants: [TENANT], isArchived: false, state: 'published', type: 'article',
    name, index: `n:${name} t:article`, title: 'Blatten', subTitle: 'Vorher / Nachher', notes: 'Demo des Vorher/Nachher-Blocks', tags: '',
    color: COLOR_PRIMARY, colSize: '12', roleNeeded: 'registered',
    content: { htmlContent: '<p></p>', colSize: 3, position: VIEW_POSITION_TOP },
    properties: { images: [], blocks: demoBlocks(), datePublished: date },
  };
}

export function demoPage(sectionIds) {
  return {
    tenants: [TENANT], isArchived: false, isPrivate: true, state: 'published', type: 'content',
    name: 'Vorher / Nachher (Demo)', title: 'Vorher / Nachher (Demo)', subTitle: '', abstract: '',
    index: `n:Vorher / Nachher (Demo) k:${PAGE_ID}`, notes: 'before/after block demo page', tags: '', meta: [], blogType: '',
    bannerUrl: '', bannerAltText: '', logoUrl: '', logoAltText: '',
    sections: sectionIds,
  };
}

/** The row in «Tests & Demos». Plain label: demo content, German only. */
export function menuRow() {
  return {
    tenants: [TENANT], isArchived: false, data: [], description: '', tags: '', roleNeeded: 'registered',
    name: ROW_MENU, action: 'navigate', url: `/private/${PAGE_ID}/c-contentpage`, icon: 'swap-horizontal', label: 'Vorher / Nachher',
    menuItems: [], index: `n:${ROW_MENU} a:navigate k:${ROW_MENU}`,
  };
}

const arr = (v) => (Array.isArray(v) ? v : []);

/** Appends a child name to a parent menu's children unless listed. */
export function planChildren(children, name) {
  const list = arr(children);
  return list.includes(name) ? { action: 'skip', menuItems: list } : { action: 'update', menuItems: [...list, name] };
}

/**
 * `--apply`, `--assets <dir>` (required unless --skip-upload), `--skip-upload`, `--before-release` (skip what a
 * production user would see: the menu row).
 */
export function parseArgs(argv) {
  const out = { apply: false, assets: '', skipUpload: false, live: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') out.apply = true;
    else if (a === '--skip-upload') out.skipUpload = true;
    else if (a === '--before-release') out.live = false;
    else if (a === '--assets') out.assets = argv[++i] ?? '';
    else return { error: `unknown argument: ${a}` };
  }
  if (!out.skipUpload && !out.assets) return { error: '--assets <dir> is required (or --skip-upload)' };
  return out;
}
