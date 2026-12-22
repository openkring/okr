import { describe, expect, it } from 'vitest';

import { CategoryListModel, DrawingModel, UserModel } from '@okr/shared-models';

import { canViewDrawing, heldRoles, roleMismatchWarning, sectionEditRoleOptions, vectorSectionCanEdit, vectorViewState } from './vector-section.util';

const user = (roles: Record<string, boolean>): UserModel => ({ roles } as unknown as UserModel);

describe('vector section (spec 1.239 §8.1)', () => {
  it('vectorSectionCanEdit needs both the section and the drawing edit role', () => {
    expect(vectorSectionCanEdit({ editRoleNeeded: 'contentAdmin' }, { editRoleNeeded: 'admin' }, ['contentAdmin'])).toBe(false);
    expect(vectorSectionCanEdit({}, { editRoleNeeded: 'contentAdmin' }, ['contentAdmin'])).toBe(true);
  });

  it('vectorSectionCanEdit: absent edit roles mean contentAdmin; nobody signed in never edits', () => {
    expect(vectorSectionCanEdit({}, {}, ['registered'])).toBe(false);
    expect(vectorSectionCanEdit({ editRoleNeeded: 'registered' }, { editRoleNeeded: 'registered' }, ['registered'])).toBe(true);
    expect(vectorSectionCanEdit({ editRoleNeeded: 'registered' }, { editRoleNeeded: 'registered' }, undefined)).toBe(false);
    expect(vectorSectionCanEdit({}, { editRoleNeeded: 'contentAdmin' }, ['admin'])).toBe(true);
  });

  it('roleMismatchWarning is true when the section is more open than the drawing', () => {
    expect(roleMismatchWarning('none', 'registered')).toBe(true);
    expect(roleMismatchWarning('registered', 'registered')).toBe(false);
  });

  it('roleMismatchWarning: a section without a stored roleNeeded counts as registered, like its form shows it', () => {
    expect(roleMismatchWarning(undefined, 'registered')).toBe(false);
    expect(roleMismatchWarning(undefined, undefined)).toBe(false);
    expect(roleMismatchWarning(undefined, 'contentAdmin')).toBe(true);
    expect(roleMismatchWarning('', 'registered')).toBe(true);
  });

  it('canViewDrawing follows the drawings rule: public roles incl. anonymous, content managers, else the role', () => {
    expect(canViewDrawing('anonymous', undefined)).toBe(true);
    expect(canViewDrawing('public', undefined)).toBe(true);
    expect(canViewDrawing('anonymous', user({ registered: true }))).toBe(true);
    expect(canViewDrawing(undefined, undefined)).toBe(false);
    expect(canViewDrawing(undefined, user({ registered: true }))).toBe(true);
    expect(canViewDrawing('treasurer', user({ registered: true }))).toBe(false);
    expect(canViewDrawing('treasurer', user({ registered: true, contentAdmin: true }))).toBe(true);
    expect(canViewDrawing('treasurer', user({ registered: true, privileged: true }))).toBe(true);
  });

  it('roleMismatchWarning compares who sees what, not a rank', () => {
    expect(roleMismatchWarning('public', 'registered')).toBe(true);
    expect(roleMismatchWarning('registered', 'public')).toBe(false);
    expect(roleMismatchWarning('contentAdmin', 'registered')).toBe(false);
    expect(roleMismatchWarning('treasurer', 'contentAdmin')).toBe(true);   // a treasurer sees the section, not the drawing
    expect(roleMismatchWarning('admin', 'contentAdmin')).toBe(false);
    expect(roleMismatchWarning('', 'registered')).toBe(true);                // absent section role = everyone
    expect(roleMismatchWarning('registered', undefined)).toBe(false);        // absent drawing role = 'registered'
  });

  it('vectorViewState is "missing" for an archived or absent drawing', () => {
    expect(vectorViewState(undefined)).toBe('missing');
    expect(vectorViewState({ isArchived: true } as DrawingModel)).toBe('missing');
  });

  it('vectorViewState is "missing" for a viewer without the drawing role, "empty" before the first version', () => {
    const drawing = { isArchived: false, documentKey: 'v1' } as DrawingModel;
    expect(vectorViewState(drawing, false)).toBe('missing');
    expect(vectorViewState({ ...drawing, documentKey: '' } as DrawingModel)).toBe('empty');
    expect(vectorViewState(drawing)).toBe('ready');
  });

  it('heldRoles lists the roles set to true', () => {
    expect(heldRoles(user({ registered: true, contentAdmin: true, admin: false }))).toEqual(['registered', 'contentAdmin']);
    expect(heldRoles(undefined)).toBeUndefined();
  });

  it('sectionEditRoleOptions offers only roles the user holds, never a public one, and keeps the current value', () => {
    const roles = { name: 'roles', items: ['public', 'registered', 'contentAdmin', 'admin'].map((name) => ({ name })) } as unknown as CategoryListModel;
    const names = (c: CategoryListModel | undefined) => c?.items.map((i) => i.name);
    expect(names(sectionEditRoleOptions(roles, user({ registered: true, contentAdmin: true })))).toEqual(['registered', 'contentAdmin']);
    expect(names(sectionEditRoleOptions(roles, user({ registered: true, contentAdmin: true }), 'admin'))).toEqual(['registered', 'contentAdmin', 'admin']);
    expect(sectionEditRoleOptions(undefined, user({}))).toBeUndefined();
  });
});
