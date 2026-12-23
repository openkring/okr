import { describe, expect, it } from 'vitest';

import { drawingVersionBasePath } from './drawing-paths';
import { isConnectivityFailure, isOwnVersionCopy, reconnectStep } from './drawing-offline.util';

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
  it('reloads from the server when nothing is unsaved', () => {
    expect(reconnectStep({ hasUnsaved: false, copyKey: 'v1', serverDocumentKey: undefined })).toBe('reload');
  });

  it('enables editing on the copy when the server still points at it', () => {
    expect(reconnectStep({ hasUnsaved: true, copyKey: 'v1', serverDocumentKey: 'v1' })).toBe('enable');
  });

  it('reloads (draft kept) when the server moved on', () => {
    expect(reconnectStep({ hasUnsaved: true, copyKey: 'v1', serverDocumentKey: 'v2' })).toBe('reload');
    expect(reconnectStep({ hasUnsaved: true, copyKey: 'v1', serverDocumentKey: '' })).toBe('reload');
  });

  it('stays read-only while the server cannot be asked', () => {
    expect(reconnectStep({ hasUnsaved: true, copyKey: 'v1', serverDocumentKey: undefined })).toBe('stay');
  });
});
