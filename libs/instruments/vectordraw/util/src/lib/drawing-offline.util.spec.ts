import { describe, expect, it } from 'vitest';

import { drawingVersionBasePath } from './drawing-paths';
import { isConnectivityFailure, isOwnVersionCopy, isStaleDrawingBase, reconnectStep } from './drawing-offline.util';

describe('isConnectivityFailure', () => {
  it('is any failure while the browser is offline', () => {
    expect(isConnectivityFailure(new Error('version not found'), false)).toBe(true);
  });

  it('is a network failure of fetch or an unavailable Firestore while online', () => {
    expect(isConnectivityFailure(new TypeError('Failed to fetch'), true)).toBe(true);
    expect(isConnectivityFailure(new TypeError('Load failed'), true)).toBe(true);
    expect(isConnectivityFailure(new TypeError('NetworkError when attempting to fetch resource.'), true)).toBe(true);
    expect(isConnectivityFailure({ code: 'unavailable' }, true)).toBe(true);
  });

  it('is never a denial, a validation error or a programming error while online', () => {
    expect(isConnectivityFailure({ code: 'permission-denied' }, true)).toBe(false);
    expect(isConnectivityFailure(new Error('DrawingFileService.loadVersion: version v1 not found.'), true)).toBe(false);
    expect(isConnectivityFailure(new Error('HTTP 403'), true)).toBe(false);
    expect(isConnectivityFailure(new TypeError("Cannot read properties of undefined (reading 'fabric')"), true)).toBe(false);
    expect(isConnectivityFailure(undefined, true)).toBe(false);
  });
});

describe('isOwnVersionCopy', () => {
  const base = drawingVersionBasePath('scs', 'dr1', '2026-12-22T10:00:00.000Z');
  const own = { type: 'drawing', svgPath: `${base}.svg`, nativePath: `${base}.okrdraw.json` };

  it('accepts the files of a version of this drawing', () => {
    expect(isOwnVersionCopy(own, 'scs', 'dr1')).toBe(true);
  });

  it('refuses another type, another drawing, another tenant or a missing path', () => {
    expect(isOwnVersionCopy({ ...own, type: 'other' }, 'scs', 'dr1')).toBe(false);
    expect(isOwnVersionCopy(own, 'scs', 'dr2')).toBe(false);
    expect(isOwnVersionCopy(own, 'kring', 'dr1')).toBe(false);
    expect(isOwnVersionCopy({ ...own, svgPath: undefined }, 'scs', 'dr1')).toBe(false);
    expect(isOwnVersionCopy({ ...own, nativePath: 'tenant/scs/document/other.json' }, 'scs', 'dr1')).toBe(false);
    // `dr1-…` must not match a drawing keyed `dr` (the prefix ends with the separator)
    expect(isOwnVersionCopy(own, 'scs', 'dr')).toBe(false);
  });
});

describe('reconnectStep', () => {
  it('enables editing on the copy when the server still points at it', () => {
    expect(reconnectStep({ copyKey: 'v1', serverDocumentKey: 'v1' })).toBe('enable');
  });

  it('reloads the server version when the server moved on or has none', () => {
    expect(reconnectStep({ copyKey: 'v1', serverDocumentKey: 'v2' })).toBe('reload');
    expect(reconnectStep({ copyKey: 'v1', serverDocumentKey: '' })).toBe('reload');
  });

  it('stays read-only while the server cannot be asked', () => {
    expect(reconnectStep({ copyKey: 'v1', serverDocumentKey: undefined })).toBe('stay');
  });
});

describe('isStaleDrawingBase (R24)', () => {
  it('is not stale when the server still points at the base', () => {
    expect(isStaleDrawingBase('v1', 'v1')).toBe(false);
    expect(isStaleDrawingBase('', '')).toBe(false);
    expect(isStaleDrawingBase(undefined, '')).toBe(false);   // a drawing without a version yet
  });

  it('is stale when another version became current, or the base vanished', () => {
    expect(isStaleDrawingBase('v2', 'v1')).toBe(true);
    expect(isStaleDrawingBase('v1', '')).toBe(true);
    expect(isStaleDrawingBase('', 'v1')).toBe(true);
  });

  it('never checks without a base', () => {
    expect(isStaleDrawingBase('v2', undefined)).toBe(false);
  });
});
