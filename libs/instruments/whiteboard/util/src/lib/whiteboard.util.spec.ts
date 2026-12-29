import { describe, expect, it } from 'vitest';

import { CategoryListModel, DrawingModel, RoleName, Roles, UserModel, WhiteboardModel } from '@okr/shared-models';
import { drawingSvgPath } from '@okr/instruments-vectordraw-util';

import {
  clampItemSize,
  MIN_ITEM_HEIGHT,
  MIN_ITEM_WIDTH,
  boardDrawingInherit,
  boardListQueries,
  boardRoleOptions,
  boardRoleValues,
  canEditBoard,
  canSeeBoard,
  clampToCanvas,
  DEFAULT_DRAWING_HEIGHT,
  DEFAULT_DRAWING_WIDTH,
  itemFootprint,
  mergeBoards,
  whiteboardDrawingView,
  createItem,
  createLabel,
  createNote,
  createWhiteboard,
  defaultBoardEditRole,
  DEFAULT_LABEL_WIDTH,
  getItemLink,
  isAutoSized,
  getWhiteboardIndex,
  getWhiteboardIndexInfo,
  isWhiteboard,
  itemCenter,
  zoneAtPoint,
  zoneOfItem,
} from './whiteboard.util';
import de from '../i18n/de.json';
import en from '../i18n/en.json';
import es from '../i18n/es.json';
import fr from '../i18n/fr.json';
import itTexts from '../i18n/it.json';
import { FOUR_QUADRANT_WHITEBOARD, getTemplateTextKeys, getWhiteboardTemplate, WHITEBOARD_TEMPLATES } from './whiteboard-templates';

const TENANT = 'scs';

describe('createWhiteboard', () => {
  it('creates an empty blank board for the tenant by default', () => {
    const wb = createWhiteboard(TENANT, 'My board');
    expect(wb.name).toBe('My board');
    expect(wb.templateKey).toBe('');
    expect(wb.tenants).toEqual([TENANT]);
    expect(wb.items).toEqual([]);
  });

  it('clones template default items with fresh keys', () => {
    const template = getWhiteboardTemplate('four-quadrant');
    template.defaultItems = [createNote(10, 10, 'seed')];
    const a = createWhiteboard(TENANT, 'A', 'four-quadrant');
    const b = createWhiteboard(TENANT, 'B', 'four-quadrant');
    expect(a.items).toHaveLength(1);
    expect(a.items[0].key).not.toBe(b.items[0].key); // fresh keys, no shared ids
    template.defaultItems = []; // restore the shared constant for other tests
  });
});

describe('createItem / createNote / createLabel', () => {
  it('creates a note that is sized to its content', () => {
    const s = createNote(100, 200, 'hello');
    expect(s.kind).toBe('sticker');
    expect(s.text).toBe('hello');
    expect(s.x).toBe(100);
    expect(s.y).toBe(200);
    expect(s).toMatchObject({ w: 0, h: 0, description: '', url: '' });
    expect(isAutoSized(s)).toBe(true);
  });

  it('creates a label that is sized to its content', () => {
    const l = createLabel(0, 0);
    expect(l.kind).toBe('label');
    expect(isAutoSized(l)).toBe(true);
  });

  it('keeps a size once resized, but not the old fixed default size', () => {
    expect(isAutoSized({ ...createNote(0, 0), w: 200, h: 90 })).toBe(false);
    expect(isAutoSized({ ...createNote(0, 0), w: 160, h: 120 })).toBe(true);
    expect(isAutoSized({ ...createLabel(0, 0), w: 220, h: 44 })).toBe(true);
    expect(isAutoSized(createItem('drawing', 0, 0))).toBe(false);
  });

  it('gives only a note the last used note colour', () => {
    expect(createItem('sticker', 0, 0, '', '', '#03a9f4').color).toBe('#03a9f4');
    expect(createItem('sticker', 0, 0).color).toBe('');
    expect(createItem('label', 0, 0, '', '', '#03a9f4').color).toBe('');
    expect(createItem('drawing', 0, 0, '', 'd1', '#03a9f4').color).toBe('');
  });

  it('gives every item a distinct key', () => {
    expect(createItem('sticker', 0, 0).key).not.toBe(createItem('sticker', 0, 0).key);
  });
});

describe('getItemLink', () => {
  const note = createNote(0, 0);

  it('returns web addresses and app pages', () => {
    expect(getItemLink({ ...note, url: 'https://example.com' })).toBe('https://example.com');
    expect(getItemLink({ ...note, url: '/private/x' })).toBe('/private/x');
  });

  it('returns nothing without a usable link', () => {
    expect(getItemLink(note)).toBe('');
    expect(getItemLink({ ...note, url: undefined })).toBe('');
    expect(getItemLink({ ...note, url: 'javascript:alert(1)' })).toBe('');
    expect(getItemLink({ ...createItem('drawing', 0, 0), url: 'https://example.com' })).toBe('');
  });
});

describe('itemCenter', () => {
  it('returns the geometric centre', () => {
    const s = { ...createNote(0, 0), w: 100, h: 40 };
    expect(itemCenter(s)).toEqual({ x: 50, y: 20 });
  });
});

describe('zoneAtPoint / zoneOfItem', () => {
  const t = FOUR_QUADRANT_WHITEBOARD;

  it('maps points to the containing quadrant', () => {
    expect(zoneAtPoint(t, 10, 10)).toBe('q1');
    expect(zoneAtPoint(t, 900, 10)).toBe('q2');
    expect(zoneAtPoint(t, 10, 600)).toBe('q3');
    expect(zoneAtPoint(t, 900, 600)).toBe('q4');
  });

  it('returns "" for a point outside every zone', () => {
    expect(zoneAtPoint(t, 5000, 5000)).toBe('');
  });

  it('classifies an item by its centre — dragging across the axis reclassifies it', () => {
    const s = { ...createNote(700, 400), w: 100, h: 40 }; // centre (750,420) → q1
    expect(zoneOfItem(t, s)).toBe('q1');
    const moved = { ...s, x: 800 }; // centre (850,420) → q2
    expect(zoneOfItem(t, moved)).toBe('q2');
  });
});

describe('clampItemSize', () => {
  const t = FOUR_QUADRANT_WHITEBOARD; // 1600 x 1000

  it('takes the requested size in whole units', () => {
    expect(clampItemSize(t, createNote(100, 100), 300.4, 200.6)).toEqual({ w: 300, h: 201 });
  });

  it('never goes below the minimum', () => {
    expect(clampItemSize(t, createNote(100, 100), -50, 0)).toEqual({ w: MIN_ITEM_WIDTH, h: MIN_ITEM_HEIGHT });
  });

  it('stops at the canvas edge', () => {
    expect(clampItemSize(t, createNote(1400, 900), 900, 900)).toEqual({ w: 200, h: 100 });
  });

  it('keeps the proportions of a drawing', () => {
    const drawing = createItem('drawing', 0, 0); // 320 x 180
    expect(clampItemSize(t, drawing, 640, 5)).toEqual({ w: 640, h: 360 });
    expect(clampItemSize(t, { ...drawing, y: 820 }, 1600, 900)).toEqual({ w: 320, h: 180 });
    expect(clampItemSize(t, drawing, 0, 0)).toEqual({ w: 60, h: 34 });
  });

  it('keeps an icon square, inside the canvas and big enough to grab', () => {
    const icon = createItem('icon', 100, 100, '', '', '', 'star');
    expect(clampItemSize(t, icon, 200, 90)).toEqual({ w: 200, h: 200 });
    expect(clampItemSize(t, { ...icon, y: 900 }, 300, 300)).toEqual({ w: 100, h: 100 });
    expect(clampItemSize(t, icon, 0, 0)).toEqual({ w: 40, h: 40 });
  });
});

describe('templates', () => {
  it('have unique keys and zone ids (the editor resolves zone labels by id)', () => {
    const keys = WHITEBOARD_TEMPLATES.map(t => t.key);
    const ids = WHITEBOARD_TEMPLATES.flatMap(t => t.zones.map(z => z.id));
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('place SWOT and Eisenhower items in the right quadrant', () => {
    expect(zoneAtPoint(getWhiteboardTemplate('swot'), 900, 600)).toBe('swot-threats');
    expect(zoneAtPoint(getWhiteboardTemplate('eisenhower'), 900, 10)).toBe('eisenhower-schedule');
  });

  it('place BCG items by market share and growth, and nothing on the axes', () => {
    const bcg = getWhiteboardTemplate('bcg');
    expect(zoneAtPoint(bcg, 100, 100)).toBe('bcg-stars');
    expect(zoneAtPoint(bcg, 700, 100)).toBe('bcg-question-marks');
    expect(zoneAtPoint(bcg, 100, 600)).toBe('bcg-cash-cows');
    expect(zoneAtPoint(bcg, 700, 600)).toBe('bcg-dogs');
    expect(zoneAtPoint(bcg, 20, 300)).toBe('');
  });

  it('place items by the axes: small values at the bottom left', () => {
    const effort = getWhiteboardTemplate('effort-benefit');
    expect(zoneAtPoint(effort, 100, 100)).toBe('effort-benefit-quick-wins');
    expect(zoneAtPoint(effort, 700, 600)).toBe('effort-benefit-drop');
    const stakeholder = getWhiteboardTemplate('stakeholder');
    expect(zoneAtPoint(stakeholder, 700, 100)).toBe('stakeholder-involve');
    expect(zoneAtPoint(stakeholder, 100, 600)).toBe('stakeholder-watch');
    const risk = getWhiteboardTemplate('risk');
    expect(zoneAtPoint(risk, 1100, 100)).toBe('risk-3-3');
    expect(zoneAtPoint(risk, 100, 800)).toBe('risk-1-1');
    expect(risk.captions?.find(c => c.id === 'risk-y-high')?.y).toBe(70);
    expect(risk.captions?.find(c => c.id === 'risk-y-low')?.y).toBe(610);
  });

  it('name the risk level by likelihood times impact', () => {
    for (const zone of getWhiteboardTemplate('risk').zones) {
      const [likelihood, impact] = zone.id.split('-').slice(1).map(Number);
      const score = likelihood * impact;
      const level = score >= 6 ? 'highRisk' : score >= 3 ? 'mediumRisk' : 'lowRisk';
      expect(zone.labelKey.endsWith('.' + level)).toBe(true);
      expect([zone.x, zone.y]).toEqual([70 + (impact - 1) * 350, 70 + (3 - likelihood) * 270]);
    }
  });

  it('put the columns side by side', () => {
    expect(zoneAtPoint(getWhiteboardTemplate('retrospective'), 500, 400)).toBe('retrospective-stop');
    expect(zoneAtPoint(getWhiteboardTemplate('kanban'), 1100, 800)).toBe('kanban-done');
  });

  it('have all their texts in every language (check-i18n cannot see composed keys)', () => {
    const keys = [...Object.values(getTemplateTextKeys()), ...WHITEBOARD_TEMPLATES.flatMap(t => [t.labelKey, t.descriptionKey])];
    for (const [language, texts] of Object.entries({ de, en, es, fr, it: itTexts })) {
      const missing = keys.filter(key => !key.replace('@instruments/whiteboard/util.', '').split('.')
        .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], texts));
      expect(missing, language).toEqual([]);
    }
  });

  it('give every text on the canvas its own id', () => {
    const count = WHITEBOARD_TEMPLATES.reduce((sum, t) => sum + (t.captions?.length ?? 0)
      + t.zones.reduce((n, z) => n + 1 + (z.hintKey ? 1 : 0), 0), 0);
    const keys = getTemplateTextKeys();
    expect(Object.keys(keys).length).toBe(count);
    expect(keys['bcg-stars.hint']).toBe('@instruments/whiteboard/util.template.bcg.starsHint');
  });
});

describe('clampToCanvas', () => {
  it('keeps an item fully inside the canvas', () => {
    const t = FOUR_QUADRANT_WHITEBOARD; // 1600 x 1000
    const off = { ...createNote(-50, -50), w: 160, h: 120 };
    expect(clampToCanvas(t, off)).toEqual({ x: 0, y: 0 });
    const over = { ...createNote(2000, 2000), w: 160, h: 120 };
    expect(clampToCanvas(t, over)).toEqual({ x: 1440, y: 880 });
  });
});

describe('isWhiteboard', () => {
  it('accepts a real whiteboard model', () => {
    expect(isWhiteboard(createWhiteboard(TENANT, 'x'), TENANT)).toBe(true);
  });

  it('rejects nullish and primitive values', () => {
    expect(isWhiteboard(null, TENANT)).toBe(false);
    expect(isWhiteboard(undefined, TENANT)).toBe(false);
    expect(isWhiteboard('nope', TENANT)).toBe(false);
    expect(isWhiteboard(42, TENANT)).toBe(false);
  });
});

describe('getWhiteboardIndex', () => {
  it('indexes the name and item texts', () => {
    const wb = createWhiteboard(TENANT, 'Retro');
    wb.items = [createNote(0, 0, 'Keep'), createLabel(0, 0, 'Stop')];
    const index = getWhiteboardIndex(wb);
    expect(index).toContain('n:Retro');
    expect(index).toContain('Keep');
    expect(index).toContain('Stop');
  });

  it('omits the item segment when no item has text', () => {
    const wb = createWhiteboard(TENANT, 'Empty');
    expect(getWhiteboardIndex(wb)).not.toContain('it:');
  });
});

describe('getWhiteboardIndexInfo', () => {
  it('describes the index segments', () => {
    expect(getWhiteboardIndexInfo()).toContain('n:name');
    expect(getWhiteboardIndexInfo()).toContain('it:itemTexts');
  });
});

/*-------------------------- board rights (spec 1.239 §4.3, mirrors firestore.rules whiteboards) --------------------------------*/

const member: Roles = { registered: true };
const contentAdmin: Roles = { registered: true, contentAdmin: true };
const privileged: Roles = { registered: true, privileged: true };
const admin: Roles = { admin: true };

function boardBy(authorKey: string, extra: Partial<WhiteboardModel> = {}): WhiteboardModel {
  const wb = createWhiteboard(TENANT, 'Brett');
  wb.author = { key: authorKey, name1: 'A', name2: 'B', modelType: 'person', type: '', subType: '', label: '' };
  return Object.assign(wb, extra);
}

describe('canSeeBoard / canEditBoard', () => {
  it('legacy board without new fields: author and privileged edit, member does not', () => {
    const wb = boardBy('pAuthor');
    expect(canEditBoard(wb, 'pAuthor', member)).toBe(true);
    expect(canEditBoard(wb, 'pPriv', privileged)).toBe(true);
    expect(canEditBoard(wb, 'pMember', member)).toBe(false);
    expect(canSeeBoard(wb, 'pAuthor', member)).toBe(true);
    expect(canSeeBoard(wb, 'pPriv', privileged)).toBe(true);
    expect(canSeeBoard(wb, 'pMember', member)).toBe(false);
  });

  it("cleared roles ('') behave like a legacy board", () => {
    const wb = boardBy('pAuthor', { roleNeeded: '' as RoleName, editRoleNeeded: '' as RoleName });
    expect(canEditBoard(wb, 'pAuthor', member)).toBe(true);
    expect(canEditBoard(wb, 'pMember', member)).toBe(false);
    expect(canSeeBoard(wb, 'pMember', member)).toBe(false);
  });

  it('roleNeeded widens visibility: registered member sees a board with empty visibility', () => {
    const wb = boardBy('pAuthor', { visibility: '', roleNeeded: 'registered' });
    expect(canSeeBoard(wb, 'pMember', member)).toBe(true);
    expect(canEditBoard(wb, 'pMember', member)).toBe(false);
  });

  it('editRoleNeeded set: contentAdmin edits, author without the role does not', () => {
    const wb = boardBy('pAuthor', { editRoleNeeded: 'contentAdmin' });
    expect(canEditBoard(wb, 'pCA', contentAdmin)).toBe(true);
    expect(canEditBoard(wb, 'pAuthor', member)).toBe(false);
    // the author still sees it (boardOwn), the edit role holder too
    expect(canSeeBoard(wb, 'pAuthor', member)).toBe(true);
  });

  it('content manager set is contentAdmin or privileged (admin covers both), as in the rule', () => {
    const wb = boardBy('pAuthor');
    expect(canEditBoard(wb, 'pCA', contentAdmin)).toBe(true);
    expect(canEditBoard(wb, 'pAdmin', admin)).toBe(true);
    expect(canSeeBoard(wb, 'pCA', contentAdmin)).toBe(true);
  });

  it('editRoleNeeded narrows even for content managers', () => {
    const wb = boardBy('pAuthor', { editRoleNeeded: 'admin' });
    expect(canEditBoard(wb, 'pCA', contentAdmin)).toBe(false);
    expect(canEditBoard(wb, 'pAdmin', admin)).toBe(true);
  });

  it('visibility is a role; empty visibility opens nothing, a public role means every signed-in user', () => {
    expect(canSeeBoard(boardBy('pAuthor', { visibility: 'registered' }), 'pMember', member)).toBe(true);
    expect(canSeeBoard(boardBy('pAuthor', { visibility: 'privileged' }), 'pMember', member)).toBe(false);
    expect(canSeeBoard(boardBy('pAuthor', { roleNeeded: 'public' }), 'pMember', member)).toBe(true);
    expect(canSeeBoard(boardBy('pAuthor', { roleNeeded: 'anonymous' }), 'pMember', member)).toBe(true);
  });

  it('an edit role holder sees the board, as the rule lets him read it', () => {
    expect(canSeeBoard(boardBy('pAuthor', { editRoleNeeded: 'registered' }), 'pMember', member)).toBe(true);
  });

  it('nobody signed in sees or edits nothing; an empty personKey never matches the author', () => {
    const wb = boardBy('');
    expect(canSeeBoard(wb, undefined, undefined)).toBe(false);
    expect(canEditBoard(wb, '', member)).toBe(false);
    expect(canSeeBoard(wb, '', member)).toBe(false);
  });
});

describe('boardRoleValues', () => {
  it('a member passes registered and the public spellings', () => {
    expect(boardRoleValues(member).sort()).toEqual(['anonymous', 'none', 'public', 'registered']);
  });

  it('a treasurer passes treasurer and registered (registeredCovered)', () => {
    expect(boardRoleValues({ treasurer: true })).toEqual(expect.arrayContaining(['treasurer', 'registered', 'public']));
  });

  it('a tripAdmin passes kiosk too; nobody passes uhuModerator (not in the rule list)', () => {
    expect(boardRoleValues({ tripAdmin: true })).toEqual(expect.arrayContaining(['tripAdmin', 'kiosk', 'registered']));
    expect(boardRoleValues({ uhuModerator: true })).toEqual([]);
  });

  it('no roles: nothing', () => {
    expect(boardRoleValues(undefined)).toEqual([]);
    expect(boardRoleValues({})).toEqual([]);
  });
});

describe('boardListQueries', () => {
  const sys = [
    { key: 'isArchived', operator: '==', value: false },
    { key: 'tenants', operator: 'array-contains-any', value: [TENANT, 'system'] },
  ];

  it('content managers keep the single tenant query', () => {
    expect(boardListQueries(TENANT, 'pCA', contentAdmin)).toEqual([sys]);
    expect(boardListQueries(TENANT, 'pPriv', privileged)).toEqual([sys]);
    expect(boardListQueries(TENANT, 'pAdmin', admin)).toEqual([sys]);
  });

  it('members get one provable query per rule branch: author, visibility, roleNeeded, editRoleNeeded', () => {
    const values = boardRoleValues(member);
    expect(boardListQueries(TENANT, 'pMember', member)).toEqual([
      [...sys, { key: 'author.key', operator: '==', value: 'pMember' }],
      [...sys, { key: 'visibility', operator: 'in', value: values }],
      [...sys, { key: 'roleNeeded', operator: 'in', value: values }],
      [...sys, { key: 'editRoleNeeded', operator: 'in', value: values }],
    ]);
  });

  it('instruments (only visibility): author and visibility, content managers unchanged', () => {
    expect(boardListQueries(TENANT, 'pMember', member, ['visibility'])).toEqual([
      [...sys, { key: 'author.key', operator: '==', value: 'pMember' }],
      [...sys, { key: 'visibility', operator: 'in', value: boardRoleValues(member) }],
    ]);
    expect(boardListQueries(TENANT, 'pPriv', privileged, ['visibility'])).toEqual([sys]);
  });

  it('no personKey: no author query; no roles at all: no role queries', () => {
    expect(boardListQueries(TENANT, '', member).some(q => q.some(c => c.key === 'author.key'))).toBe(false);
    expect(boardListQueries(TENANT, 'pX', {})).toEqual([[...sys, { key: 'author.key', operator: '==', value: 'pX' }]]);
  });

  it('signed out: no query at all', () => {
    expect(boardListQueries(TENANT, undefined, undefined)).toEqual([]);
  });

  it('every in-list stays within the 30-disjunction limit together with the two tenants', () => {
    const many: Roles = { registered: true, resourceAdmin: true, eventAdmin: true, memberAdmin: true, treasurer: true,
      groupAdmin: true, kiosk: true, tripAdmin: true, auditor: true };
    for (const q of boardListQueries(TENANT, 'p', many)) {
      const inList = q.find(c => c.operator === 'in');
      if (inList) expect((inList.value as string[]).length * 2).toBeLessThanOrEqual(30);
    }
  });
});

describe('mergeBoards', () => {
  it('drops duplicates by okey and sorts by name', () => {
    const a = Object.assign(boardBy('p'), { okey: 'a', name: 'Zeta' });
    const b = Object.assign(boardBy('p'), { okey: 'b', name: 'alpha' });
    expect(mergeBoards([[a, b], [b], [a]]).map(w => w.okey)).toEqual(['b', 'a']);
  });
});

describe('boardRoleOptions', () => {
  const roles = { items: ['public', 'anonymous', 'registered', 'privileged', 'contentAdmin', 'admin'].map(name => ({ name, icon: '' })) } as unknown as CategoryListModel;
  const user = (r: Roles) => ({ roles: r } as UserModel);
  const names = (c: CategoryListModel | undefined) => c?.items.map(i => i.name);

  it('view: a member gets only the roles he holds, no public one', () => {
    expect(names(boardRoleOptions(roles, 'view', user(member)))).toEqual(['registered']);
  });

  it('view: a content manager also gets the public roles', () => {
    expect(names(boardRoleOptions(roles, 'view', user(contentAdmin)))).toEqual(['public', 'anonymous', 'registered', 'contentAdmin']);
  });

  it('edit: never a public role, only held ones; keep stays', () => {
    expect(names(boardRoleOptions(roles, 'edit', user(contentAdmin)))).toEqual(['registered', 'contentAdmin']);
    expect(names(boardRoleOptions(roles, 'edit', user(member), 'admin'))).toEqual(['registered', 'admin']);
  });

  it('undefined stays undefined', () => {
    expect(boardRoleOptions(undefined, 'view', user(member))).toBeUndefined();
  });
});

describe('boardDrawingInherit', () => {
  const inherit = (extra: Partial<WhiteboardModel>) => boardDrawingInherit(boardBy('p', extra));

  it('a narrow board roleNeeded is kept', () => {
    expect(inherit({ roleNeeded: 'privileged' }).roleNeeded).toBe('privileged');
  });

  it('a public board roleNeeded (public, none, anonymous) becomes registered — never a public drawing', () => {
    for (const role of ['public', 'none', 'anonymous']) {
      expect(inherit({ roleNeeded: role as RoleName }).roleNeeded).toBe('registered');
    }
  });

  it('no roleNeeded: the visibility role when it is a non-public role', () => {
    expect(inherit({ visibility: 'privileged' }).roleNeeded).toBe('privileged');
    expect(inherit({ visibility: 'registered' }).roleNeeded).toBe('registered');
  });

  it('no roleNeeded and no (or a public) visibility: contentAdmin, not every member', () => {
    expect(inherit({}).roleNeeded).toBe('contentAdmin');
    expect(inherit({ visibility: '' }).roleNeeded).toBe('contentAdmin');
    expect(inherit({ visibility: 'public' }).roleNeeded).toBe('contentAdmin');
    expect(inherit({ roleNeeded: '' as RoleName }).roleNeeded).toBe('contentAdmin');
  });

  it('editRoleNeeded: the board one, else the drawing default', () => {
    expect(inherit({ editRoleNeeded: 'registered' }).editRoleNeeded).toBe('registered');
    expect(inherit({}).editRoleNeeded).toBe('contentAdmin');
    expect(inherit({ editRoleNeeded: '' as RoleName }).editRoleNeeded).toBe('contentAdmin');
  });
});

describe('defaultBoardEditRole', () => {
  const cat = (...names: string[]) => ({ items: names.map(name => ({ name, icon: '' })) } as unknown as CategoryListModel);

  it('contentAdmin when offered', () => {
    expect(defaultBoardEditRole(cat('registered', 'contentAdmin'))).toBe('contentAdmin');
  });

  it("else '' (author and content managers) — never the first offered role", () => {
    expect(defaultBoardEditRole(cat('registered'))).toBe('');
    expect(defaultBoardEditRole(undefined)).toBe('');
  });
});

describe('createItem icon', () => {
  it('keeps the icon name with its set, a size of its own and no note colour', () => {
    const icon = createItem('icon', 5, 6, '', '', '#ff0000', 'filetypes:pdf');
    expect(icon).toMatchObject({ kind: 'icon', icon: 'filetypes:pdf', x: 5, y: 6, w: 64, h: 64, color: '' });
    expect(isAutoSized(icon)).toBe(false);
    expect(createItem('sticker', 0, 0, '', '', '', 'star')).not.toHaveProperty('icon');
  });
});

describe('createItem drawing', () => {
  it('creates a drawing item with its key and the drawing footprint', () => {
    const item = createItem('drawing', 5, 6, '', 'd1');
    expect(item.kind).toBe('drawing');
    expect(item.drawingKey).toBe('d1');
    expect(item.w).toBe(DEFAULT_DRAWING_WIDTH);
    expect(item.h).toBe(DEFAULT_DRAWING_HEIGHT);
    expect(itemFootprint('drawing')).toEqual({ w: DEFAULT_DRAWING_WIDTH, h: DEFAULT_DRAWING_HEIGHT });
    expect(itemFootprint('label').w).toBe(DEFAULT_LABEL_WIDTH);
  });

  it('note and label carry no drawingKey', () => {
    expect('drawingKey' in createNote(0, 0)).toBe(false);
  });
});

describe('whiteboardDrawingView', () => {
  const base = { imgixBaseUrl: 'https://img.test', tenantId: TENANT };
  const drawing = (o: Partial<DrawingModel> = {}) => Object.assign(new DrawingModel(TENANT), {
    okey: 'd1', documentKey: 'v1', updatedAt: '2026-12-22T10:00:00Z', ...o,
  });
  const user = (r: Roles) => ({ roles: r, personKey: 'p' } as UserModel);

  it('loading until the read answered', () => {
    expect(whiteboardDrawingView(undefined, false, { ...base, boardEditable: true, currentUser: user(member) }).state).toBe('loading');
  });

  it('missing when absent, archived or not visible — without any name', () => {
    const opts = { ...base, boardEditable: true, currentUser: user(member) };
    expect(whiteboardDrawingView(undefined, true, opts)).toEqual({ state: 'missing', svgUrl: '', canEdit: false });
    expect(whiteboardDrawingView(drawing({ isArchived: true }), true, opts).state).toBe('missing');
    expect(whiteboardDrawingView(drawing({ roleNeeded: 'privileged' }), true, opts).state).toBe('missing');
  });

  it('visible as the drawings read rule decides (one shared mirror): content manager, public spellings', () => {
    const priv = drawing({ roleNeeded: 'privileged' });
    expect(whiteboardDrawingView(priv, true, { ...base, boardEditable: false, currentUser: user(contentAdmin) }).state).toBe('ready');
    expect(whiteboardDrawingView(drawing({ roleNeeded: 'anonymous' }), true, { ...base, boardEditable: false, currentUser: user(member) }).state).toBe('ready');
    expect(whiteboardDrawingView(drawing({ roleNeeded: '' as never }), true, { ...base, boardEditable: false, currentUser: user(member) }).state).toBe('ready');
    expect(whiteboardDrawingView(drawing({ roleNeeded: 'uhuModerator' }), true, { ...base, boardEditable: false, currentUser: user({ uhuModerator: true } as Roles) }).state).toBe('missing');
  });

  it('ready: svg path derived from updatedAt (no docs read)', () => {
    const view = whiteboardDrawingView(drawing(), true, { ...base, boardEditable: false, currentUser: user(member) });
    expect(view.state).toBe('ready');
    expect(view.svgUrl).toBe(`https://img.test/${drawingSvgPath(TENANT, 'd1', '2026-12-22T10:00:00Z')}`);
    expect(view.documentKey).toBe(drawing().documentKey);
    expect(view.svgPath).toBe(drawingSvgPath(TENANT, 'd1', '2026-12-22T10:00:00Z'));
    expect(view.canEdit).toBe(false);
  });

  it('empty before the first version', () => {
    expect(whiteboardDrawingView(drawing({ documentKey: '' }), true, { ...base, boardEditable: true, currentUser: user(contentAdmin) }).state).toBe('empty');
  });

  it('editable only with the board edit right AND the drawing edit role', () => {
    const d = drawing({ editRoleNeeded: 'contentAdmin' });
    expect(whiteboardDrawingView(d, true, { ...base, boardEditable: true, currentUser: user(member) }).canEdit).toBe(false);
    expect(whiteboardDrawingView(d, true, { ...base, boardEditable: false, currentUser: user(contentAdmin) }).canEdit).toBe(false);
    expect(whiteboardDrawingView(d, true, { ...base, boardEditable: true, currentUser: user(contentAdmin) }).canEdit).toBe(true);
  });
});
