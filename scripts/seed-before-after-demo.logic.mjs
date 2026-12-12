/**
 * Planning logic of the before/after demo seed. Pure: no Firestore, no Storage, tested by
 * seed-before-after-demo.test.mjs.
 *
 * The demo page shows the landslide of Blatten (Lötschental, 28 May 2025) twice: once with a horizontal and
 * once with a vertical slider, so both orientations of the `before-after` section can be tried side by side.
 */

export const TENANT = 'kring';
export const PAGE_ID = 'before-after-demo';
export const SUB_MENU = 'tests-demos';
export const ROW_MENU = 'before-after-demo';
export const ROOT_MENU = `main_${TENANT}`;
export const STORAGE_DIR = `tenant/${TENANT}/test/before-after`;
export const SECTION_TYPE_CATEGORY = 'section_type';
export const SECTION_TYPE_ITEM = { name: 'before-after', icon: 'image' };

/** The section-type icon of the picker (`'before-after' | svgIcon:'section'`). */
export const ICON_FILE = 'scripts/assets/section-icon-before-after.svg';
export const ICON_PATH = 'logo/section/before-after.svg';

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

const sectionBase = (id, title, subTitle) => ({
  tenants: [TENANT], isArchived: false, state: 'published', type: 'before-after',
  name: id, index: `n:${id} t:before-after`, title, subTitle, notes: 'Demo der Vorher/Nachher-Sektion', tags: '',
  color: COLOR_PRIMARY, colSize: '12', roleNeeded: 'registered',
  content: { htmlContent: '<p></p>', colSize: 3, position: VIEW_POSITION_TOP },
});

const blattenImages = () => ({
  before: image('blatten-before.png', 'Blatten im Lötschental vor dem Bergsturz'),
  after: image('blatten-after.png', 'Blatten im Lötschental nach dem Bergsturz vom 28. Mai 2025'),
  beforeLabel: 'Vorher',
  afterLabel: 'Nachher',
});

export function horizontalSection() {
  return {
    ...sectionBase('before-after-demo-horizontal', 'Blatten – waagrecht', 'Zieh den Schieber nach links oder rechts.'),
    properties: { ...blattenImages(), orientation: 'horizontal', start: 50 },
  };
}

export function verticalSection() {
  return {
    ...sectionBase('before-after-demo-vertical', 'Blatten – senkrecht', 'Zieh den Schieber nach oben oder unten.'),
    properties: { ...blattenImages(), orientation: 'vertical', start: 40 },
  };
}

export function demoPage(sectionIds) {
  return {
    tenants: [TENANT], isArchived: false, isPrivate: true, state: 'published', type: 'content',
    name: 'Vorher / Nachher (Demo)', title: 'Vorher / Nachher (Demo)', subTitle: '', abstract: '',
    index: `n:Vorher / Nachher (Demo) k:${PAGE_ID}`, notes: 'before-after section demo page', tags: '', meta: [], blogType: '',
    bannerUrl: '', bannerAltText: '', logoUrl: '', logoAltText: '',
    sections: sectionIds,
  };
}

/** The row in «Tests & Demos». Plain label: demo content, German only. */
export function menuRow() {
  return {
    tenants: [TENANT], isArchived: false, data: [], description: '', tags: '', roleNeeded: 'registered',
    name: ROW_MENU, action: 'navigate', url: `/private/${PAGE_ID}/c-contentpage`, icon: 'image', label: 'Vorher / Nachher',
    menuItems: [], index: `n:${ROW_MENU} a:navigate k:${ROW_MENU}`,
  };
}

/** The `icons` record of the section icon (set `section`), as the icon repository's sync would write it. */
export function iconDoc(size, updated) {
  return {
    name: 'before-after', type: 'section', notes: '', tags: '', searchFields: 'vorher nachher vergleich slider',
    index: 'n:before-after t:section', tenants: ['system'], isArchived: false, fullPath: ICON_PATH, size, updated,
  };
}

const arr = (v) => (Array.isArray(v) ? v : []);

/** The `section_type` category: append the item unless one of that name exists. */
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
 * production user would see: the section-picker item and the menu row), `--no-picker`.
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
