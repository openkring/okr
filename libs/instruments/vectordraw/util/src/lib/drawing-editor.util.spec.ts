import { describe, expect, it } from 'vitest';

import { DrawingModel, RoleName, UserModel } from '@okr/shared-models';

import { createEmptyDrawingDocument, DrawingDocument, drawingPayload } from './drawing-document';
import {
  canEditDrawing, canViewDrawing, DrawingDraft, drawingDraftKey, isVersionDue, shouldOfferDraft, shouldWriteVersion,
  VERSION_INTERVAL_MS,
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

describe('shouldOfferDraft', () => {
  const empty = createEmptyDrawingDocument(1600, 900);
  const current = drawingPayload(empty);

  it('is false without a draft', () => {
    expect(shouldOfferDraft(undefined, drawing({ updatedAt: '2026-12-22T09:00:00.000Z' }), current)).toBe(false);
  });

  it('is true for a draft newer than the current version with other content', () => {
    const d = draft(withLine(empty), '2026-12-22T10:00:00.000Z');
    expect(shouldOfferDraft(d, drawing({ updatedAt: '2026-12-22T09:00:00.000Z' }), current)).toBe(true);
  });

  it('is false for a draft older than the current version (someone saved since)', () => {
    const d = draft(withLine(empty), '2026-12-22T08:00:00.000Z');
    expect(shouldOfferDraft(d, drawing({ updatedAt: '2026-12-22T09:00:00.000Z' }), current)).toBe(false);
  });

  it('is false for a draft with the same content as the current version', () => {
    const d = draft({ ...empty }, '2026-12-22T10:00:00.000Z');
    expect(shouldOfferDraft(d, drawing({ updatedAt: '2026-12-22T09:00:00.000Z' }), current)).toBe(false);
  });

  it('offers a draft of a drawing that has never been saved', () => {
    const d = draft(withLine(empty), '2026-12-22T10:00:00.000Z');
    expect(shouldOfferDraft(d, drawing({ updatedAt: '' }), current)).toBe(true);
  });

  it('is false for a draft of another drawing', () => {
    const d = { ...draft(withLine(empty), '2026-12-22T10:00:00.000Z'), drawingKey: 'other' };
    expect(shouldOfferDraft(d, drawing({ updatedAt: '' }), current)).toBe(false);
  });
});

describe('drawingDraftKey', () => {
  it('keys a draft by drawing and user', () => {
    expect(drawingDraftKey('d1', 'p1')).toBe('d1|p1');
    expect(drawingDraftKey('d1', 'p1')).not.toBe(drawingDraftKey('d1', 'p2'));
  });
});
