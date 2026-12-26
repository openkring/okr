import { IMAGE_CONFIG_SHAPE, ImageConfig } from '@okr/shared-models';

/** What the album reads of a guest's footprint; the clips of a section are only read for their addresses. */
export interface GuestAlbumFootprint {
  title: string;
  sections?: {
    photos: { key: string; url: string; thumb: string }[];
    videos?: { url: string; poster: string }[];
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

/**
 * Gives the images of an open slider the addresses the photos have now. It changes the entries themselves: a modal keeps
 * the list it was opened with, and the slider reads an address when it gets to the image.
 */
export function renewGuestImages(images: ImageConfig[], photos: GuestAlbumPhoto[]): void {
  const urls = new Map(photos.map(({ key, url }) => [key, url]));
  for (const image of images) image.url = urls.get(image.label) ?? image.url;
}

/** All signed addresses of the footprints: photos, track photos, clips and their posters. */
export function guestSignedUrls(footprints: GuestAlbumFootprint[]): string[] {
  return footprints.flatMap(({ sections }) => (sections ?? []).flatMap((section) => [
    ...section.photos.flatMap(({ url, thumb }) => [url, thumb]),
    ...(section.videos ?? []).flatMap(({ url, poster }) => [url, poster]),
    ...(section.track?.photos ?? []).flatMap(({ url, thumb }) => [url, thumb]),
  ])).filter((url) => url !== '');
}

/** Whether one of the signed addresses has run out, or does so within minutes. */
export function guestUrlsExpired(urls: string[], now: number): boolean {
  return urls.some((url) => urlEnd(url) < now + EXPIRY_MARGIN_MS);
}

/** When a signed address ends: imgix names the time (`expires`, unix seconds), the storage of the clips its start and duration. */
function urlEnd(url: string): number {
  const expires = /[?&]expires=(\d+)/.exec(url);
  if (expires) return Number(expires[1]) * 1000;
  const start = /[?&]X-Goog-Date=(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/.exec(url);
  const seconds = /[?&]X-Goog-Expires=(\d+)/.exec(url);
  if (!start || !seconds) return Infinity;
  const [year, month, day, hour, minute, second] = start.slice(1).map(Number);
  return Date.UTC(year, month - 1, day, hour, minute, second) + Number(seconds[1]) * 1000;
}
