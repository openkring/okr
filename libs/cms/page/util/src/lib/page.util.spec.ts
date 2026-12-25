import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PageModel } from '@okr/shared-models';
import * as coreUtils from '@okr/shared-util-core';
import { getPageTitle, isPage } from './page.util';

// Mock shared utility functions
vi.mock('@okr/shared-util-core', async importOriginal => {
  const actual = await importOriginal<typeof coreUtils>();
  return {
    ...actual,
    isType: vi.fn(),
  };
});

// Proactively mock shared-i18n to prevent Angular compiler errors
vi.mock('@okr/shared-i18n', () => ({
  okrTranslate: vi.fn(),
}));

describe('Page Utils', () => {
  const mockIsType = vi.mocked(coreUtils.isType);
  const tenantId = 'tenant-1';
  let page: PageModel;

  beforeEach(() => {
    vi.clearAllMocks();
    page = new PageModel(tenantId);
    page.okey = 'page-1';
    page.name = 'Home Page';
    page.tags = 'home,main';
    page.title = 'Welcome to the Home Page';
    page.type = 'content';
    page.state = 'published';
    page.notes = 'Some notes';
    page.sections = ['section-1', 'section-2'];
  });

  describe('getPageTitle', () => {
    it('should return the title, not the name', () => {
      expect(getPageTitle(page)).toBe('Welcome to the Home Page');
    });

    it('should fall back to the name when the title is empty, blank or missing', () => {
      expect(getPageTitle({ name: 'Inhalt', title: '' })).toBe('Inhalt');
      expect(getPageTitle({ name: 'Inhalt', title: '  ' })).toBe('Inhalt');
      expect(getPageTitle({ name: 'Inhalt' } as PageModel)).toBe('Inhalt');
    });

    it('should return an empty string while no page is loaded', () => {
      expect(getPageTitle(undefined)).toBe('');
    });
  });

  describe('isPage', () => {
    it('should use the isType utility to check the object type', () => {
      mockIsType.mockReturnValue(true);
      expect(isPage({}, tenantId)).toBe(true);
      expect(mockIsType).toHaveBeenCalledWith({}, expect.any(PageModel));

      mockIsType.mockReturnValue(false);
      expect(isPage({}, tenantId)).toBe(false);
    });
  });
});
