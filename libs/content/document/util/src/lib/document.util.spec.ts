import { describe, it, expect, vi, beforeEach } from 'vitest';
import { warn } from '@okr/shared-util-core';
import { checkMimeType, getDocumentStoragePath } from './document.util';

// Mock all external dependencies
vi.mock('@okr/shared-categories');
vi.mock('@okr/shared-util-core');

describe('Document Utils', () => {
  const mockWarn = vi.mocked(warn);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('checkMimeType', () => {
    it('should return true for any image type', () => {
      expect(checkMimeType('image/jpeg')).toBe(true);
      expect(checkMimeType('image/png')).toBe(true);
    });

    it('should return true for PDF when imagesOnly is false', () => {
      expect(checkMimeType('application/pdf', false)).toBe(true);
    });

    it('should return false for PDF when imagesOnly is true', () => {
      expect(checkMimeType('application/pdf', true)).toBe(false);
    });

    it('should return false for other types', () => {
      expect(checkMimeType('text/plain')).toBe(false);
      expect(checkMimeType('application/json')).toBe(false);
    });
  });

  describe('getDocumentStoragePath', () => {
    it('should return the correct path when all parameters are valid', () => {
      const path = getDocumentStoragePath('tenant-1', 'person', 'person-key');
      expect(path).toBe('tenant-1/person/person-key/documents');
    });

    it('should return undefined and warn if key is undefined', () => {
      const path = getDocumentStoragePath('tenant-1', 'person');
      expect(path).toBeUndefined();
      expect(mockWarn).toHaveBeenCalledWith('document.util.getDocumentStoragePath -> key is undefined');
    });
  });

});
