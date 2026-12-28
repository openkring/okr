import { IMAGE_ACCEPT_ATTRIBUTE } from '@okr/shared-constants';
import { describe, expect, it } from 'vitest';
import { acceptFor, availableSources, capFiles, matchesAccept, uploadErrorReason } from './file-source.util';

describe('file-source rules', () => {
  it('image on web offers upload and storage', () =>
    expect(availableSources({ preset: 'image' }, 'web')).toEqual(['upload', 'storage']));
  it('image on ios and android offers all four', () => {
    expect(availableSources({ preset: 'image' }, 'ios')).toEqual(['upload', 'gallery', 'camera', 'storage']);
    expect(availableSources({ preset: 'image' }, 'android')).toEqual(['upload', 'gallery', 'camera', 'storage']);
  });
  it('offers the clipboard before the storage, only where images can be read from it', () => {
    expect(availableSources({ preset: 'image' }, 'web', { clipboard: true })).toEqual(['upload', 'clipboard', 'storage']);
    expect(availableSources({ preset: 'receipt' }, 'web', { clipboard: true, files: true, anonymous: true })).toEqual(['upload', 'clipboard']);
    expect(availableSources({ preset: 'image' }, 'web', { clipboard: false })).not.toContain('clipboard');
  });
  it('offers the clipboard only where the site takes PNG', () => {
    const offered = (preset: 'image' | 'document' | 'svg' | 'video' | 'audio', mimeTypes?: string[]) =>
      availableSources({ preset, mimeTypes }, 'web', { clipboard: true }).includes('clipboard');
    expect(offered('document')).toBe(true);
    expect(offered('document', ['*/*'])).toBe(true);
    expect(offered('image', ['image/*'])).toBe(true);
    expect(offered('document', ['application/pdf'])).toBe(false);
    for (const preset of ['svg', 'video', 'audio'] as const) expect(offered(preset)).toBe(false);
  });
  it('a list of sources without the clipboard leaves it out', () =>
    expect(availableSources({ preset: 'image', sources: ['upload'] }, 'web', { clipboard: true })).toEqual(['upload']));
  it('sources narrows, never widens', () =>
    expect(availableSources({ preset: 'svg', sources: ['upload', 'camera'] }, 'ios')).toEqual(['upload']));
  it('anonymous never gets storage', () =>
    expect(availableSources({ preset: 'image' }, 'web', { anonymous: true })).toEqual(['upload']));
  it('pickFiles without copy drops storage', () =>
    expect(availableSources({ preset: 'image' }, 'ios', { files: true })).toEqual(['upload', 'gallery', 'camera']));
  it('pickFiles with copy keeps storage', () =>
    expect(availableSources({ preset: 'image' }, 'web', { files: true, copyAvailable: true })).toEqual(['upload', 'storage']));
  it('tenant banner narrowing', () =>
    expect(acceptFor('image', ['image/jpeg', 'image/png']).nativeTypes).toEqual(['image/jpeg', 'image/png']));
  it('narrowed accept adds bare extensions only for kept types', () => {
    expect(acceptFor('image', ['image/png', 'image/webp']).accept).toBe('image/png,image/webp,.webp');
    expect(acceptFor('image', ['image/heic']).accept).toBe('image/heic,.heic');
  });
  it('narrowing to heic keeps native types and accept in step', () =>
    expect(acceptFor('image', ['image/heic'])).toEqual({ accept: 'image/heic,.heic', nativeTypes: ['image/heic'] }));
  it('receipt accepts HEIC by extension too (a browser that cannot decode it reports no type)', () => {
    const { accept, nativeTypes } = acceptFor('receipt');
    expect(accept.split(',')).toEqual(expect.arrayContaining(['application/pdf', 'image/heic', '.heic', '.heif']));
    expect(nativeTypes).not.toContain('.heic');
  });
  it('receipt lists only what the OCR reads', () => {
    const { nativeTypes } = acceptFor('receipt');
    expect(nativeTypes).toEqual(['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
  });
  it('narrowed receipt', () =>
    expect(acceptFor('receipt', ['application/pdf'])).toEqual({ accept: 'application/pdf', nativeTypes: ['application/pdf'] }));
  it('image narrowing admits svg when the caller lists it', () => {
    const r = acceptFor('image', ['image/jpeg', 'image/svg+xml']);
    expect(r.nativeTypes).toEqual(['image/jpeg', 'image/svg+xml']);
    expect(r.accept).toContain('image/svg+xml');
  });
  it('default image accept has no svg', () => {
    expect(acceptFor('image').accept).not.toContain('svg');
    expect(acceptFor('image').nativeTypes).not.toContain('image/svg+xml');
  });
  it('mimeTypes overrides the preset list, even beyond it', () => {
    const r = acceptFor('document', ['application/pdf', 'message/rfc822', 'application/vnd.oasis.opendocument.text', '.eml', '.odt']);
    expect(r.nativeTypes).toEqual(['application/pdf', 'message/rfc822', 'application/vnd.oasis.opendocument.text']);
    expect(r.accept).toBe('application/pdf,message/rfc822,application/vnd.oasis.opendocument.text,.eml,.odt');
  });
  it('bare extensions in the override reach accept only, never the native picker', () => {
    const r = acceptFor('document', ['text/markdown', '.md', 'image/heic', '.heic']);
    expect(r.nativeTypes).toEqual(['text/markdown', 'image/heic']);
    expect(r.accept).toBe('text/markdown,image/heic,.md,.heic');
  });
  it('*/* overrides to any file', () =>
    expect(acceptFor('document', ['*/*'])).toEqual({ accept: '', nativeTypes: [] }));
  it('document on ios offers all four, on web upload and storage', () => {
    expect(availableSources({ preset: 'document' }, 'ios')).toEqual(['upload', 'gallery', 'camera', 'storage']);
    expect(availableSources({ preset: 'document' }, 'web')).toEqual(['upload', 'storage']);
    expect(availableSources({ preset: 'document', sources: ['upload', 'storage'] }, 'android')).toEqual(['upload', 'storage']);
  });
  it('HEIC with empty type matches the image accept', () =>
    expect(matchesAccept(new File([''], 'IMG_1.HEIC', { type: '' }), IMAGE_ACCEPT_ATTRIBUTE)).toBe(true));
  it('pdf does not match the image accept', () =>
    expect(matchesAccept(new File([''], 'a.pdf', { type: 'application/pdf' }), IMAGE_ACCEPT_ATTRIBUTE)).toBe(false));
  it('wildcards match', () => {
    expect(matchesAccept(new File([''], 'a.pdf', { type: 'application/pdf' }), '*/*')).toBe(true);
    expect(matchesAccept(new File([''], 'a.png', { type: 'image/png' }), 'image/*')).toBe(true);
    expect(matchesAccept(new File([''], 'a.pdf', { type: 'application/pdf' }), 'image/*')).toBe(false);
  });
  it('capFiles respects existing', () =>
    expect(capFiles([1, 2, 3, 4], 10, 8)).toEqual({ kept: [1, 2], dropped: 2 }));
  it('capFiles without max keeps all', () => expect(capFiles([1, 2], undefined)).toEqual({ kept: [1, 2], dropped: 0 }));
  it('maps storage codes to plain reasons', () => {
    expect(uploadErrorReason('storage/retry-limit-exceeded')).toBe('network');
    expect(uploadErrorReason('storage/unknown')).toBe('network');
    expect(uploadErrorReason('storage/quota-exceeded')).toBe('too_large');
    expect(uploadErrorReason('storage/unauthorized')).toBe('denied');
    expect(uploadErrorReason('storage/unauthorized-app')).toBe('denied');
    expect(uploadErrorReason('storage/canceled')).toBe('cancelled');
    expect(uploadErrorReason('x')).toBe('unknown');
  });
});
