/*
   image references: a compact string form for an ImageConfig.url that points at a live subject
   (a person's or org's current avatar, or an icon) instead of a fixed storage path.
   avatar:person.<okey> | avatar:org.<okey> | icon:<qualified name> | http(s)://… | <storage path>
*/

export type ImageRef = { kind: 'path' | 'http' | 'avatar' | 'icon' | 'empty'; key: string };

const AVATAR_PREFIX = 'avatar:';
const ICON_PREFIX = 'icon:';
const HTTP_PATTERN = /^https?:\/\//;

export function parseImageRef(url: string | undefined): ImageRef {
  if (!url) return { kind: 'empty', key: '' };
  if (url.startsWith(AVATAR_PREFIX)) return keyed('avatar', url.slice(AVATAR_PREFIX.length));
  if (url.startsWith(ICON_PREFIX)) return keyed('icon', url.slice(ICON_PREFIX.length));
  if (HTTP_PATTERN.test(url)) return { kind: 'http', key: url };
  return { kind: 'path', key: url };
}

export function avatarRef(modelType: 'person' | 'org', okey: string): string {
  return `${AVATAR_PREFIX}${modelType}.${okey}`;
}

export function iconRef(qualifiedName: string): string {
  return `${ICON_PREFIX}${qualifiedName}`;
}

export function isImageRef(url: string | undefined): boolean {
  const { kind } = parseImageRef(url);
  return kind === 'avatar' || kind === 'icon';
}

function keyed(kind: 'avatar' | 'icon', key: string): ImageRef {
  return key.length > 0 ? { kind, key } : { kind: 'empty', key: '' };
}
