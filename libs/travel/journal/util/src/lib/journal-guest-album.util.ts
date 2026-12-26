import { IMAGE_CONFIG_SHAPE, ImageConfig } from '@okr/shared-models';

/** What the album reads of a guest's footprint; the clips of a section are not part of it. */
export interface GuestAlbumFootprint {
  title: string;
  sections?: {
    photos: { key: string; url: string; thumb: string }[];
    track?: { photos: { imageKey: string; url: string; thumb: string }[] };
  }[];
}

/** A photo of the journey with its signed addresses and the title of the footprint it is from. */
export interface GuestAlbumPhoto { key: string; url: string; thumb: string; footprintTitle: string }

/** Addresses that end sooner count as expired: the photos further down the album are loaded only when they are scrolled to. */
const EXPIRY_MARGIN_MS = 5 * 60 * 1000;

/** All photos in the order of footprints, sections and photos, each once: at its first place. */
export function guestAlbumPhotos(footprints: GuestAlbumFootprint[]): GuestAlbumPhoto[] {
  const photos = new Map<string, GuestAlbumPhoto>();
  for (const { title, sections } of footprints) {
    for (const section of sections ?? []) {
      const trackPhotos = (section.track?.photos ?? []).map(({ imageKey, url, thumb }) => ({ key: imageKey, url, thumb }));
      for (const { key, url, thumb } of [...section.photos, ...trackPhotos]) {
        if (!photos.has(key)) photos.set(key, { key, url, thumb, footprintTitle: title });
      }
    }
  }
  return [...photos.values()];
}

/** The photos as the album section draws them. It looks up the small versions by `label`, so that is the photo's key. */
export function guestAlbumImages(photos: GuestAlbumPhoto[]): { images: ImageConfig[]; thumbUrls: Record<string, string> } {
  return {
    images: photos.map(({ key, url, footprintTitle }) => ({ ...IMAGE_CONFIG_SHAPE, label: key, url, altText: footprintTitle, overlay: footprintTitle })),
    thumbUrls: Object.fromEntries(photos.map(({ key, thumb }) => [key, thumb])),
  };
}

/** Whether two albums show the same photos in the same places; the addresses may differ. */
export function sameGuestPhotos(a: GuestAlbumPhoto[], b: GuestAlbumPhoto[]): boolean {
  return a.length === b.length && a.every((photo, i) => photo.key === b[i].key);
}

/** Whether the signed addresses (`expires`, unix seconds) have run out, or do so within minutes. */
export function guestUrlsExpired(photos: GuestAlbumPhoto[], now: number): boolean {
  return photos.some(({ thumb }) => {
    const expires = Number(/[?&]expires=(\d+)/.exec(thumb)?.[1] ?? Infinity);
    return expires * 1000 < now + EXPIRY_MARGIN_MS;
  });
}
