import { beforeEach, describe, expect, it, vi } from 'vitest';

const getPhoto = vi.fn();
vi.mock('@capacitor/camera', () => ({
  Camera: { getPhoto: (...a: unknown[]) => getPhoto(...a) },
  CameraSource: { Camera: 'CAMERA' },
  CameraResultType: { Uri: 'uri' },
}));

import { takeCameraPhoto } from './camera.util';

describe('takeCameraPhoto', () => {
  beforeEach(() => {
    getPhoto.mockReset();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ blob: async () => new Blob([url], { type: 'image/jpeg' }) })));
  });

  it('returns the photo as a file and uses the camera', async () => {
    getPhoto.mockResolvedValue({ webPath: 'file:///x/shot.jpg' });
    const files = await takeCameraPhoto();
    expect(files.map((f) => f.name)).toEqual(['shot.jpg']);
    expect(getPhoto).toHaveBeenCalledWith(expect.objectContaining({ source: 'CAMERA', resultType: 'uri', quality: 90 }));
  });

  it('returns no files when the user cancels', async () => {
    getPhoto.mockRejectedValue(new Error('User cancelled photos app'));
    expect(await takeCameraPhoto()).toEqual([]);
  });

  it('rethrows other errors', async () => {
    getPhoto.mockRejectedValue(new Error('permission denied'));
    await expect(takeCameraPhoto()).rejects.toThrow('permission denied');
  });
});
