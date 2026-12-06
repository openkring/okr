import { describe, expect, it } from 'vitest';

import { PrivacyUsage } from '@okr/shared-models';

import {
  getPhotoUsageName,
  hasPhotoRestriction,
  imageAudienceOf,
  mayOfferPortrait,
  objectsToPhotos,
  photoUsageMatches,
  PHOTO_USAGE_ALL,
} from './photo-declaration.util';

describe('photo-declaration.util', () => {
  describe('getPhotoUsageName', () => {
    it('maps each tier to its category item name', () => {
      expect(getPhotoUsageName(PrivacyUsage.Public)).toBe('public');
      expect(getPhotoUsageName(PrivacyUsage.Restricted)).toBe('restricted');
      expect(getPhotoUsageName(PrivacyUsage.Protected)).toBe('protected');
    });

    // legacy person documents have no usageImages at all — Firestore reads skip model defaults
    it('treats a missing declaration as public', () => {
      expect(getPhotoUsageName(undefined)).toBe('public');
    });
  });

  describe('hasPhotoRestriction', () => {
    it('is false for public and for a missing declaration', () => {
      expect(hasPhotoRestriction(PrivacyUsage.Public)).toBe(false);
      expect(hasPhotoRestriction(undefined)).toBe(false);
    });

    it('is true for both restricted and protected', () => {
      expect(hasPhotoRestriction(PrivacyUsage.Restricted)).toBe(true);
      expect(hasPhotoRestriction(PrivacyUsage.Protected)).toBe(true);
    });
  });

  describe('objectsToPhotos', () => {
    it('is true only for protected — restricted still allows internal use', () => {
      expect(objectsToPhotos(PrivacyUsage.Protected)).toBe(true);
      expect(objectsToPhotos(PrivacyUsage.Restricted)).toBe(false);
      expect(objectsToPhotos(PrivacyUsage.Public)).toBe(false);
      expect(objectsToPhotos(undefined)).toBe(false);
    });
  });

  describe('photoUsageMatches', () => {
    it('passes everything for "all" and for an empty selection', () => {
      expect(photoUsageMatches(PrivacyUsage.Protected, PHOTO_USAGE_ALL)).toBe(true);
      expect(photoUsageMatches(PrivacyUsage.Public, '')).toBe(true);
    });

    it('matches on the selected tier', () => {
      expect(photoUsageMatches(PrivacyUsage.Protected, 'protected')).toBe(true);
      expect(photoUsageMatches(PrivacyUsage.Restricted, 'protected')).toBe(false);
    });

    it('lets a person with no declaration match the public filter', () => {
      expect(photoUsageMatches(undefined, 'public')).toBe(true);
      expect(photoUsageMatches(undefined, 'protected')).toBe(false);
    });
  });

  describe('imageAudienceOf', () => {
    it('is public for the public role and for no role at all', () => {
      expect(imageAudienceOf('none')).toBe('public');
      expect(imageAudienceOf('public')).toBe('public');
      expect(imageAudienceOf(undefined)).toBe('public');
      expect(imageAudienceOf('')).toBe('public');
    });

    it('is public for anonymous, which logged-out viewers can see', () => {
      expect(imageAudienceOf('anonymous')).toBe('public');
    });

    it('is members for any other role, including registered', () => {
      expect(imageAudienceOf('registered')).toBe('members');
      expect(imageAudienceOf('privileged')).toBe('members');
      expect(imageAudienceOf('member')).toBe('members');
    });
  });

  describe('mayOfferPortrait (spec 8.1)', () => {
    it('offers a public declaration in both audiences', () => {
      expect(mayOfferPortrait(PrivacyUsage.Public, 'public')).toBe(true);
      expect(mayOfferPortrait(PrivacyUsage.Public, 'members')).toBe(true);
    });

    it('offers a missing declaration like public in both audiences', () => {
      expect(mayOfferPortrait(undefined, 'public')).toBe(true);
      expect(mayOfferPortrait(undefined, 'members')).toBe(true);
    });

    it('offers a restricted declaration only in the members section', () => {
      expect(mayOfferPortrait(PrivacyUsage.Restricted, 'public')).toBe(false);
      expect(mayOfferPortrait(PrivacyUsage.Restricted, 'members')).toBe(true);
    });

    it('never offers a protected declaration', () => {
      expect(mayOfferPortrait(PrivacyUsage.Protected, 'public')).toBe(false);
      expect(mayOfferPortrait(PrivacyUsage.Protected, 'members')).toBe(false);
    });
  });
});
