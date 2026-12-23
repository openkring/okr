import mime from 'mime';
import { describe, expect, it } from 'vitest';
import { extensionToMimeType, MIME_TYPE_TABLE, mimeTypeToExtension } from './mime-types';

describe('MIME_TYPE_TABLE', () => {
  it('gives every extension the type the mime package gives it', () => {
    for (const [type, extensions] of MIME_TYPE_TABLE) {
      for (const ext of extensions.split(' ')) {
        expect(`${ext} → ${extensionToMimeType(ext)}`).toBe(`${ext} → ${mime.getType(ext)}`);
        expect(mime.getType(ext)).toBe(type);
      }
    }
  });

  it('gives every type the extension the mime package gives it', () => {
    for (const [type] of MIME_TYPE_TABLE) {
      expect(`${type} → ${mimeTypeToExtension(type)}`).toBe(`${type} → ${mime.getExtension(type)}`);
    }
  });
});

describe('extensionToMimeType', () => {
  it.each([
    'photo.JPG', 'IMG_0001.heic', 'tenant/scs/album/clip.mov', 'C:\\docs\\offer.docx', 'pdf', '.pdf',
    'archive.tar.gz', 'dir/pdf', 'noext', 'file.', '', 'mystery.qqq', 'a/b/.png', 'README',
  ])('matches mime for %s', (path) => {
    expect(extensionToMimeType(path)).toBe(mime.getType(path));
  });
});

describe('mimeTypeToExtension', () => {
  it.each([
    'image/jpeg', 'IMAGE/PNG', 'text/plain; charset=utf-8', ' application/pdf ', 'video/quicktime',
    'application/x-unknown', '', 'image/jpg',
  ])('matches mime for %s', (type) => {
    expect(mimeTypeToExtension(type)).toBe(mime.getExtension(type));
  });
});
