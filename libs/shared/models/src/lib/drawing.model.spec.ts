import { DEFAULT_KEY } from '@okr/shared-constants';
import { DrawingModel, effectiveEditRole } from './drawing.model';

describe('DrawingModel', () => {
  it('has the spec defaults', () => {
    const d = new DrawingModel('scs');
    expect(d.tenants).toEqual(['scs']);
    expect([d.width, d.height]).toEqual([1600, 900]);
    expect(d.roleNeeded).toBe('registered');
    expect(d.editRoleNeeded).toBe('contentAdmin');
    expect(d.documentKey).toBe(DEFAULT_KEY);
  });
  it('effectiveEditRole falls back to contentAdmin for legacy docs', () => {
    expect(effectiveEditRole({})).toBe('contentAdmin');
    expect(effectiveEditRole({ editRoleNeeded: 'admin' })).toBe('admin');
  });
});
