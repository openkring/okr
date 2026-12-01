import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Camera, CameraSource, Photo } from '@capacitor/camera';
import { Platform } from '@ionic/angular';
import { readAsFile } from '@okr/avatar-util';
import { pickPhoto } from './photo-pick.util';

vi.mock('@capacitor/camera', () => ({
  Camera: {
    getPhoto: vi.fn(),
  },
  CameraSource: {
    Prompt: 'PROMPT',
    Photos: 'PHOTOS',
  },
  CameraResultType: {
    Uri: 'uri',
  },
}));
vi.mock('@okr/avatar-util');

describe('pickPhoto', () => {
  const mockGetPhoto = vi.mocked(Camera.getPhoto);
  const mockReadAsFile = vi.mocked(readAsFile);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should use CameraSource.Prompt on mobile platforms', async () => {
    const mockPlatform = { is: vi.fn().mockReturnValue(true) } as unknown as Platform;
    mockGetPhoto.mockResolvedValue({ webPath: 'fake-path' } as Photo);
    await pickPhoto(mockPlatform);
    expect(mockPlatform.is).toHaveBeenCalledWith('mobile');
    expect(mockGetPhoto).toHaveBeenCalledWith(expect.objectContaining({ source: CameraSource.Prompt }));
  });

  it('should use CameraSource.Photos on non-mobile platforms', async () => {
    const mockPlatform = { is: vi.fn().mockReturnValue(false) } as unknown as Platform;
    mockGetPhoto.mockResolvedValue({ webPath: 'fake-path' } as Photo);
    await pickPhoto(mockPlatform);
    expect(mockPlatform.is).toHaveBeenCalledWith('mobile');
    expect(mockGetPhoto).toHaveBeenCalledWith(expect.objectContaining({ source: CameraSource.Photos }));
  });

  it('should return a file after reading it', async () => {
    const mockPlatform = { is: vi.fn().mockReturnValue(false) } as unknown as Platform;
    const mockPhoto: Photo = {
      webPath: 'fake-path', format: 'jpeg',
      saved: false
    };
    const mockFile = new File([], 'test.jpg');
    mockGetPhoto.mockResolvedValue(mockPhoto);
    mockReadAsFile.mockResolvedValue(mockFile);

    const result = await pickPhoto(mockPlatform);

    expect(mockReadAsFile).toHaveBeenCalledWith(mockPhoto, mockPlatform);
    expect(result).toBe(mockFile);
  });
});
