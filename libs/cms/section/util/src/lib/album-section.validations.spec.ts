import { describe, expect, it } from 'vitest';
import { ALBUM_SECTION_SHAPE, AlbumSection } from '@okr/shared-models';

import { albumSectionValidations } from './album-section.validations';

describe('albumSectionValidations', () => {
  it('does not flag a valid title', () => {
    expect(albumSectionValidations({ ...ALBUM_SECTION_SHAPE }).hasErrors('title')).toBe(false);
  });

  it('flags a non-string title', () => {
    const model = { ...ALBUM_SECTION_SHAPE, title: 123 } as unknown as AlbumSection;
    expect(albumSectionValidations(model).hasErrors('title')).toBe(true);
  });

  it('flags a non-string folder', () => {
    const model = { ...ALBUM_SECTION_SHAPE, properties: { ...ALBUM_SECTION_SHAPE.properties, folder: 123 } } as unknown as AlbumSection;
    expect(albumSectionValidations(model).hasErrors('folder')).toBe(true);
  });

  it('accepts the default shape, which shows videos and PDFs (a new album could not be saved)', () => {
    const result = albumSectionValidations({ ...ALBUM_SECTION_SHAPE });
    expect(ALBUM_SECTION_SHAPE.properties.showVideos).toBe(true);
    expect(result.hasErrors()).toBe(false);
  });

  it('flags a non-boolean show flag', () => {
    const model = { ...ALBUM_SECTION_SHAPE, properties: { ...ALBUM_SECTION_SHAPE.properties, showPdfs: 'yes' } } as unknown as AlbumSection;
    expect(albumSectionValidations(model).hasErrors('showPdfs')).toBe(true);
  });

  it('does not throw for a section whose properties lack imageStyle', () => {
    const model = { ...ALBUM_SECTION_SHAPE, properties: {} } as unknown as AlbumSection;
    expect(() => albumSectionValidations(model)).not.toThrow();
  });
});
