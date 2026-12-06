import { InjectionToken } from '@angular/core';

/**
 * Turns an `ImageConfig.url` that is a reference (`avatar:person.<okey>`, `icon:<name>`) into something
 * an image can load: a storage path or an absolute URL. Any other url comes back unchanged.
 * Provided by the app (avatar data-access); consumers inject it optionally and fall back to the raw url.
 */
export interface ImageRefResolver {
  resolve(url: string): string;
  /**
   * Like resolve, but may wait for what a cache does not hold yet (an avatar read from the database). For a snapshot taken once,
   * such as a mail copy; optional, without it `lookupImageUrl` uses resolve.
   */
  lookup?(url: string): Promise<string>;
}

export const IMAGE_REF_RESOLVER = new InjectionToken<ImageRefResolver>('ImageRefResolver');

/**
 * The loadable form of an `ImageConfig.url`: a reference resolved through the (optional) resolver,
 * any other url unchanged. Without a resolver (a context that does not provide one) the raw url is
 * returned. The one way a renderer turns an image url into something it can hand to imgix.
 */
export function resolveImageUrl(resolver: ImageRefResolver | null | undefined, url: string | undefined): string {
  const raw = url ?? '';
  return resolver?.resolve(raw) ?? raw;
}

/**
 * `resolveImageUrl` for a snapshot: awaits the resolver's lookup when it has one, so an avatar that is not cached yet is read
 * instead of showing the default icon. A failed lookup falls back to resolve.
 */
export async function lookupImageUrl(resolver: ImageRefResolver | null | undefined, url: string | undefined): Promise<string> {
  const raw = url ?? '';
  if (!resolver?.lookup) return resolveImageUrl(resolver, raw);
  try {
    return await resolver.lookup(raw);
  } catch {
    return resolveImageUrl(resolver, raw);
  }
}
