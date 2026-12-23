import { describe, expect, it } from 'vitest';

import { drawingSvgPath, drawingVersionBasePath, drawingVersionPathPrefix } from './drawing-paths';

describe('drawing paths', () => {
  it('every version file of a drawing shares its prefix', () => {
    expect(drawingVersionPathPrefix('scs', 'd1')).toBe('tenant/scs/document/d1-');
    expect(drawingVersionBasePath('scs', 'd1', '2026-12-22T10:11:12.345Z')).toBe('tenant/scs/document/d1-2026-12-22T10-11-12-345Z');
  });

  it('the SVG of a version follows from its save time', () => {
    expect(drawingSvgPath('scs', 'd1', '2026-12-22T10:11:12.345Z')).toBe('tenant/scs/document/d1-2026-12-22T10-11-12-345Z.svg');
  });
});
