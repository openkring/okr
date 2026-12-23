import { describe, expect, it } from 'vitest';

import { CategoryItemModel, CategoryListModel, DrawingModel, RoleName, UserModel } from '@okr/shared-models';

import { createEmptyDrawingDocument, DrawingDocument, drawingPayload } from './drawing-document';
import {
  canEditDrawing, canViewDrawing, DrawingDraft, drawingDraftKey, drawingListQuery, drawingRoleOptions, drawingRoleValues,
  isDrawingContentManager, isPublicDrawingRole, isVersionDue, mayAssignDrawingRole, mayCreateDrawing, mayViewDrawingRole,
  draftOffer, shouldWriteVersion, VERSION_INTERVAL_MS,
} from './drawing-editor.util';

function user(roles: Partial<Record<RoleName, boolean>>): UserModel {
  const u = new UserModel('scs');
  u.roles = { registered: true, ...roles } as UserModel['roles'];
  return u;
}

function drawing(extra: Partial<DrawingModel> = {}): DrawingModel {
  return Object.assign(new DrawingModel('scs'), { okey: 'd1' }, extra);
}

function withLine(doc: DrawingDocument): DrawingDocument {
  return { ...doc, fabric: { ...doc.fabric, objects: [{ type: 'Line', x1: 0, y1: 0, x2: 10, y2: 10 }] } };
}

function draft(content: DrawingDocument, savedAt: string): DrawingDraft {
  return { drawingKey: 'd1', userKey: 'p1', savedAt, baseDocumentKey: 'v1', content };
}

describe('canEditDrawing', () => {
  it('needs the drawing\'s editRoleNeeded', () => {
    const d = drawing({ editRoleNeeded: 'contentAdmin' });
    expect(canEditDrawing(d, user({}))).toBe(false);
    expect(canEditDrawing(d, user({ contentAdmin: true }))).toBe(true);
    expect(canEditDrawing(d, user({ admin: true }))).toBe(true);
  });

  it('lets members edit a drawing whose editRoleNeeded is registered', () => {
    expect(canEditDrawing(drawing({ editRoleNeeded: 'registered' }), user({}))).toBe(true);
  });

  it('treats an absent editRoleNeeded (legacy doc) as contentAdmin', () => {
    const legacy = drawing();
    delete (legacy as Partial<DrawingModel>).editRoleNeeded;
    expect(canEditDrawing(legacy, user({}))).toBe(false);
    expect(canEditDrawing(legacy, user({ contentAdmin: true }))).toBe(true);
  });

  it('is false without a drawing or without a user', () => {
    expect(canEditDrawing(undefined, user({ admin: true }))).toBe(false);
    expect(canEditDrawing(drawing({ editRoleNeeded: 'registered' }), undefined)).toBe(false);
  });
});

describe('canViewDrawing', () => {
  it('needs the drawing\'s roleNeeded', () => {
    const d = drawing({ roleNeeded: 'privileged' });
    expect(canViewDrawing(d, user({}))).toBe(false);
    expect(canViewDrawing(d, user({ privileged: true }))).toBe(true);
  });

  it('treats an absent roleNeeded as registered', () => {
    const legacy = drawing();
    delete (legacy as Partial<DrawingModel>).roleNeeded;
    expect(canViewDrawing(legacy, user({}))).toBe(true);
    expect(canViewDrawing(legacy, undefined)).toBe(false);
  });

  it('is false without a drawing', () => {
    expect(canViewDrawing(undefined, user({ admin: true }))).toBe(false);
  });

  it('opens a public drawing to everyone, signed out too (the read rule\'s pubRole)', () => {
    for (const role of ['public', 'none', 'anonymous'] as RoleName[]) {
      expect(canViewDrawing(drawing({ roleNeeded: role }), undefined)).toBe(true);
      expect(canViewDrawing(drawing({ roleNeeded: role }), user({}))).toBe(true);
    }
  });

  it('lets a content manager see a drawing whose role he does not hold', () => {
    const d = drawing({ roleNeeded: 'treasurer' });
    expect(canViewDrawing(d, user({}))).toBe(false);
    expect(canViewDrawing(d, user({ contentAdmin: true }))).toBe(true);
    expect(canViewDrawing(d, user({ privileged: true }))).toBe(true);
    expect(canViewDrawing(d, user({ admin: true }))).toBe(true);
  });
});

describe('shouldWriteVersion', () => {
  const empty = createEmptyDrawingDocument(1600, 900);

  it('is false while the canvas is loading (no document)', () => {
    expect(shouldWriteVersion(undefined, drawingPayload(empty))).toBe(false);
  });

  it('is false when the content equals the last written version', () => {
    expect(shouldWriteVersion({ ...empty }, drawingPayload(empty))).toBe(false);
  });

  it('ignores meta when comparing', () => {
    const withMeta: DrawingDocument = { ...empty, meta: { drawingKey: 'd1', savedAt: '2026-12-22T10:00:00Z' } };
    expect(shouldWriteVersion(withMeta, drawingPayload(empty))).toBe(false);
  });

  it('is true when the content changed', () => {
    expect(shouldWriteVersion(withLine(empty), drawingPayload(empty))).toBe(true);
  });

  it('is true for a first save (nothing written yet)', () => {
    expect(shouldWriteVersion(withLine(empty), undefined)).toBe(true);
  });
});

describe('isVersionDue', () => {
  const t0 = Date.parse('2026-12-22T10:00:00Z');

  it('is false without unsaved changes', () => {
    expect(isVersionDue(undefined, t0 + VERSION_INTERVAL_MS * 3)).toBe(false);
  });

  it('is false before 5 minutes of active editing', () => {
    expect(isVersionDue(t0, t0 + VERSION_INTERVAL_MS - 1)).toBe(false);
  });

  it('is true after 5 minutes of active editing', () => {
    expect(VERSION_INTERVAL_MS).toBe(5 * 60 * 1000);
    expect(isVersionDue(t0, t0 + VERSION_INTERVAL_MS)).toBe(true);
  });
});

describe('draftOffer', () => {
  const empty = createEmptyDrawingDocument(1600, 900);
  const loaded = drawingPayload(empty);
  const withBase = (base: string, savedAt: string, doc = withLine(empty)) => ({ ...draft(doc, savedAt), baseDocumentKey: base });

  it('is none without a draft, for another drawing, or for the loaded content', () => {
    expect(draftOffer(undefined, 'd1', 'v1', loaded)).toBe('none');
    expect(draftOffer({ ...withBase('v1', '2026-12-22T10:00:00.000Z'), drawingKey: 'other' }, 'd1', 'v1', loaded)).toBe('none');
    expect(draftOffer(withBase('v0', '2026-12-22T10:00:00.000Z', { ...empty }), 'd1', 'v1', loaded)).toBe('none');
  });

  it('offers edits on the loaded version', () => {
    expect(draftOffer(withBase('v1', '2026-12-22T10:00:00.000Z'), 'd1', 'v1', loaded)).toBe('same-base');
  });

  it('offers edits on another version, marked as such', () => {
    expect(draftOffer(withBase('v0', '2026-12-22T10:00:00.000Z'), 'd1', 'v1', loaded)).toBe('other-base');
  });

  it('never decides by the clock: a draft «older» than the drawing (clock skew) is still offered', () => {
    // this device's clock runs behind: the draft's savedAt lies before the other device's updatedAt
    expect(draftOffer(withBase('v1', '2020-01-01T00:00:00.000Z'), 'd1', 'v1', loaded)).toBe('same-base');
    expect(draftOffer(withBase('v0', '2020-01-01T00:00:00.000Z'), 'd1', 'v1', loaded)).toBe('other-base');
    // and a clock running ahead changes nothing either
    expect(draftOffer(withBase('v1', '2099-01-01T00:00:00.000Z', { ...empty }), 'd1', 'v1', loaded)).toBe('none');
  });

  it('offers a draft of a drawing that has never been saved', () => {
    expect(draftOffer(withBase('', '2026-12-22T10:00:00.000Z'), 'd1', '', loaded)).toBe('same-base');
  });
});

describe('drawingDraftKey', () => {
  it('keys a draft by drawing and user', () => {
    expect(drawingDraftKey('d1', 'p1')).toBe('d1|p1');
    expect(drawingDraftKey('d1', 'p1')).not.toBe(drawingDraftKey('d1', 'p2'));
  });
});

describe('isPublicDrawingRole', () => {
  it('is true for the roles that open a drawing to everyone', () => {
    for (const r of ['public', 'none', 'anonymous', '']) expect(isPublicDrawingRole(r)).toBe(true);
    expect(isPublicDrawingRole(undefined)).toBe(true);
    expect(isPublicDrawingRole('registered')).toBe(false);
  });
});

describe('mayAssignDrawingRole', () => {
  const member = user({});
  const manager = user({ contentAdmin: true });

  it('view: a public role only for a content manager', () => {
    expect(mayAssignDrawingRole('public', 'view', member)).toBe(false);
    expect(mayAssignDrawingRole('anonymous', 'view', member)).toBe(false);
    expect(mayAssignDrawingRole('public', 'view', manager)).toBe(true);
    expect(mayAssignDrawingRole('registered', 'view', member)).toBe(true);
    expect(mayAssignDrawingRole('admin', 'view', member)).toBe(true);
  });

  it('edit: only roles the user holds, never a public one', () => {
    expect(mayAssignDrawingRole('registered', 'edit', member)).toBe(true);
    expect(mayAssignDrawingRole('contentAdmin', 'edit', member)).toBe(false);
    expect(mayAssignDrawingRole('contentAdmin', 'edit', manager)).toBe(true);
    expect(mayAssignDrawingRole('public', 'edit', manager)).toBe(false);
  });

  it('nothing without a user', () => {
    expect(mayAssignDrawingRole('registered', 'view', undefined)).toBe(false);
  });
});

describe('drawingRoleOptions', () => {
  function roles(...names: string[]): CategoryListModel {
    const list = new CategoryListModel('scs');
    list.items = names.map((name) => new CategoryItemModel(name, ''));
    return list;
  }
  const all = roles('public', 'anonymous', 'registered', 'contentAdmin', 'admin');

  it('filters the items by kind and user, keeping the current value', () => {
    const member = user({});
    expect(drawingRoleOptions(all, 'view', member)?.items.map((i) => i.name)).toEqual(['registered', 'contentAdmin', 'admin']);
    expect(drawingRoleOptions(all, 'edit', member)?.items.map((i) => i.name)).toEqual(['registered']);
    expect(drawingRoleOptions(all, 'edit', member, 'admin')?.items.map((i) => i.name)).toEqual(['registered', 'admin']);
  });

  it('does not change the input list', () => {
    drawingRoleOptions(all, 'edit', user({}));
    expect(all.items).toHaveLength(5);
    expect(drawingRoleOptions(undefined, 'view', user({}))).toBeUndefined();
  });
});

describe('mayCreateDrawing', () => {
  it('needs the inherited edit role, and content manager rights for a public drawing', () => {
    const member = user({});
    expect(mayCreateDrawing({ roleNeeded: 'registered', editRoleNeeded: 'registered' }, member)).toBe(true);
    expect(mayCreateDrawing({ roleNeeded: 'public', editRoleNeeded: 'registered' }, member)).toBe(false);
    expect(mayCreateDrawing({ roleNeeded: 'registered', editRoleNeeded: 'contentAdmin' }, member)).toBe(false);
    expect(mayCreateDrawing({ roleNeeded: 'public', editRoleNeeded: 'contentAdmin' }, user({ contentAdmin: true }))).toBe(true);
  });

  it('is refused when the user could not read the new drawing (R23)', () => {
    const member = user({});
    expect(mayCreateDrawing({ roleNeeded: 'contentAdmin', editRoleNeeded: 'registered' }, member)).toBe(false);
    expect(mayCreateDrawing({ roleNeeded: 'privileged', editRoleNeeded: 'registered' }, member)).toBe(false);
    expect(mayCreateDrawing({ roleNeeded: 'contentAdmin', editRoleNeeded: 'contentAdmin' }, user({ contentAdmin: true }))).toBe(true);
    expect(mayCreateDrawing({ roleNeeded: 'privileged', editRoleNeeded: 'contentAdmin' }, user({ contentAdmin: true }))).toBe(true);
  });
});

describe('mayViewDrawingRole', () => {
  it('mirrors the read rule: public, the role itself, or content manager rights', () => {
    expect(mayViewDrawingRole('public', undefined)).toBe(true);
    expect(mayViewDrawingRole('anonymous', undefined)).toBe(true);
    expect(mayViewDrawingRole('anonymous', user({}))).toBe(true);
    expect(mayViewDrawingRole('registered', undefined)).toBe(false);
    expect(mayViewDrawingRole('registered', user({}))).toBe(true);
    expect(mayViewDrawingRole('contentAdmin', user({}))).toBe(false);
    expect(mayViewDrawingRole('treasurer', user({ privileged: true }))).toBe(true);
    expect(mayViewDrawingRole('treasurer', user({ contentAdmin: true }))).toBe(true);
  });

  it("treats '' and absent as 'registered'", () => {
    expect(mayViewDrawingRole('', undefined)).toBe(false);
    expect(mayViewDrawingRole(undefined, undefined)).toBe(false);
    expect(mayViewDrawingRole('', user({}))).toBe(true);
    expect(mayViewDrawingRole(undefined, user({}))).toBe(true);
  });

  it('never passes a role the rules do not know (uhuModerator), except for a content manager', () => {
    const moderator = new UserModel('scs');
    moderator.roles = { uhuModerator: true } as UserModel['roles'];
    expect(mayViewDrawingRole('uhuModerator', moderator)).toBe(false);
    expect(mayViewDrawingRole('uhuModerator', user({ contentAdmin: true }))).toBe(true);
  });
});

describe('isDrawingContentManager', () => {
  it('is contentAdmin, privileged or admin', () => {
    expect(isDrawingContentManager(user({}))).toBe(false);
    expect(isDrawingContentManager(user({ treasurer: true }))).toBe(false);
    expect(isDrawingContentManager(user({ contentAdmin: true }))).toBe(true);
    expect(isDrawingContentManager(user({ privileged: true }))).toBe(true);
    expect(isDrawingContentManager(user({ admin: true }))).toBe(true);
    expect(isDrawingContentManager(undefined)).toBe(false);
  });
});

describe('drawingRoleValues / drawingListQuery', () => {
  const base = [
    { key: 'isArchived', operator: '==', value: false },
    { key: 'tenants', operator: 'array-contains-any', value: ['scs', 'system'] },
  ];

  it('gives a member the roles he holds plus the public spellings', () => {
    expect(drawingRoleValues(user({}))).toEqual(['registered', 'public', 'none', 'anonymous']);
    expect(drawingRoleValues(user({ treasurer: true }))).toEqual(['registered', 'treasurer', 'public', 'none', 'anonymous']);
    expect(drawingRoleValues(user({ tripAdmin: true }))).toEqual(['registered', 'kiosk', 'tripAdmin', 'public', 'none', 'anonymous']);
    expect(drawingRoleValues(undefined)).toEqual(['public', 'none', 'anonymous']);
  });

  it('queries roleNeeded in those values for a member (a tenant query would be denied as a whole)', () => {
    expect(drawingListQuery('scs', user({}))).toEqual([
      ...base, { key: 'roleNeeded', operator: 'in', value: ['registered', 'public', 'none', 'anonymous'] },
    ]);
  });

  it('keeps the tenant query for a content manager', () => {
    expect(drawingListQuery('scs', user({ contentAdmin: true }))).toEqual(base);
    expect(drawingListQuery('scs', user({ privileged: true }))).toEqual(base);
  });

  it('stays below 30 disjunctions for every non-content-manager (values × 2 tenants)', () => {
    const all = user({ memberAdmin: true, resourceAdmin: true, eventAdmin: true, treasurer: true, groupAdmin: true,
      kiosk: true, tripAdmin: true, auditor: true, tester: true });
    expect(drawingRoleValues(all).length * 2).toBeLessThanOrEqual(30);
  });
});
