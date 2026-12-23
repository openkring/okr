import { describe, expect, it } from 'vitest';

import { drawingSvgPath, isDrawingNativeVersionPath, drawingVersionBasePath, drawingVersionPathPrefix } from './drawing-paths';

describe('drawing paths', () => {
  it('every version file of a drawing shares its prefix', () => {
    expect(drawingVersionPathPrefix('scs', 'd1')).toBe('tenant/scs/document/d1-');
    expect(drawingVersionBasePath('scs', 'd1', '2026-12-22T10:11:12.345Z')).toBe('tenant/scs/document/d1-2026-12-22T10-11-12-345Z');
  });

  it('the SVG of a version follows from its save time', () => {
    expect(drawingSvgPath('scs', 'd1', '2026-12-22T10:11:12.345Z')).toBe('tenant/scs/document/d1-2026-12-22T10-11-12-345Z.svg');
  });
});

describe('isDrawingNativeVersionPath', () => {
  const ok = drawingVersionBasePath('scs', 'd1', '2026-01-01T10:00:00.123Z') + '.okrdraw.json';

  it('accepts the native file of a version of this drawing', () => {
    expect(isDrawingNativeVersionPath(ok, 'scs', 'd1')).toBe(true);
  });

  it('rejects traversal, extra segments, other renditions, other drawings and other tenants', () => {
    expect(isDrawingNativeVersionPath('tenant/scs/document/d1-../x/2026-01-01T10-00-00-123Z.okrdraw.json', 'scs', 'd1')).toBe(false);
    expect(isDrawingNativeVersionPath('tenant/scs/document/d1-2026-01-01T10-00-00-123Z/../../x.okrdraw.json', 'scs', 'd1')).toBe(false);
    expect(isDrawingNativeVersionPath('tenant/scs/document/d1-2026-01-01T10-00-00-123Z/x.okrdraw.json', 'scs', 'd1')).toBe(false);
    expect(isDrawingNativeVersionPath(ok.replace('.okrdraw.json', '.svg'), 'scs', 'd1')).toBe(false);
    expect(isDrawingNativeVersionPath(ok, 'scs', 'd2')).toBe(false);
    expect(isDrawingNativeVersionPath(ok, 'gss', 'd1')).toBe(false);
    expect(isDrawingNativeVersionPath('tenant/scs/document/d1-v1.okrdraw.json', 'scs', 'd1')).toBe(false);
  });
});
