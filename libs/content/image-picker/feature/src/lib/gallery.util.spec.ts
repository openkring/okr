import { beforeEach, describe, expect, it, vi } from 'vitest';

const chooseFromGallery = vi.fn();
vi.mock('@capacitor/camera', () => ({
  Camera: { chooseFromGallery: (...args: unknown[]) => chooseFromGallery(...args) },
  MediaTypeSelection: { Photo: 0, Video: 1, All: 2 },
}));

import { pickGalleryFiles } from './gallery.util';

describe('pickGalleryFiles', () => {
  beforeEach(() => {
    chooseFromGallery.mockReset();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
      blob: async () => new Blob([url], { type: 'image/jpeg' }),
    })));
  });

  it('returns one file per picked photo in multiple mode', async () => {
    chooseFromGallery.mockResolvedValue({
      results: [{ webPath: 'capacitor://localhost/_capacitor_file_/a.jpg' }, { webPath: 'capacitor://localhost/_capacitor_file_/b.jpg' }],
    });
    const files = await pickGalleryFiles(true);
    expect(files.map((f) => f.name)).toEqual(['a.jpg', 'b.jpg']);
    expect(chooseFromGallery).toHaveBeenCalledWith(expect.objectContaining({ allowMultipleSelection: true, mediaType: 0 }));
  });

  it('asks for a single selection in single mode', async () => {
    chooseFromGallery.mockResolvedValue({ results: [{ webPath: 'file:///x/one.jpg' }] });
    const files = await pickGalleryFiles(false);
    expect(files).toHaveLength(1);
    expect(chooseFromGallery).toHaveBeenCalledWith(expect.objectContaining({ allowMultipleSelection: false }));
  });

  it('returns no files when the user cancels', async () => {
    chooseFromGallery.mockRejectedValue(new Error('User cancelled photos app'));
    expect(await pickGalleryFiles(true)).toEqual([]);
  });

  it('rethrows other errors', async () => {
    chooseFromGallery.mockRejectedValue(new Error('permission denied'));
    await expect(pickGalleryFiles(true)).rejects.toThrow('permission denied');
  });
});
