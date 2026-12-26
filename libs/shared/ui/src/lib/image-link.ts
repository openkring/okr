import { InjectionToken } from '@angular/core';

/** Follows the link of an image itself and returns true, or leaves it to `okr-img` with false. Gets filled, safe addresses only. */
export type ImageLinkHandler = (url: string) => boolean;

/**
 * For a host that keeps the links of its images in its own view (the guest page of a travel journal, spec 1.243).
 * Without it `okr-img` opens every link with the browser plugin: a new tab on the web.
 */
export const IMAGE_LINK_HANDLER = new InjectionToken<ImageLinkHandler>('IMAGE_LINK_HANDLER');
