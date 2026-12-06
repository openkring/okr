import type { SectionDoc } from './section-mapper';

// Twin of parseImageRef (@okr/shared-util-core, image-ref.util.ts): this lib may not import the util barrels
// (render.no-angular.spec), so the parser is mirrored here. image-refs.spec compares the two on a table of
// inputs by importing the original file directly; change both together.
const AVATAR_PREFIX = 'avatar:';
const ICON_PREFIX = 'icon:';
const HTTP_PATTERN = /^https?:\/\//;

export type RenderImageRef = { kind: 'path' | 'http' | 'avatar' | 'icon' | 'empty'; key: string };

export function parseRenderImageRef(url: string | undefined): RenderImageRef {
  if (!url) return { kind: 'empty', key: '' };
  if (url.startsWith(AVATAR_PREFIX)) return keyed('avatar', url.slice(AVATAR_PREFIX.length));
  if (url.startsWith(ICON_PREFIX)) return keyed('icon', url.slice(ICON_PREFIX.length));
  if (HTTP_PATTERN.test(url)) return { kind: 'http', key: url };
  return { kind: 'path', key: url };
}

function keyed(kind: 'avatar' | 'icon', key: string): RenderImageRef {
  return key.length > 0 ? { kind, key } : { kind: 'empty', key: '' };
}

/** Max depth of the walk through a section's properties (article blocks nest a few levels). */
const MAX_DEPTH = 8;

/** Calls `visit` for every object with a string `url` (an image config) anywhere in `value`. */
function walkImages(value: unknown, visit: (img: { url: string }) => void, depth = 0): void {
  if (depth > MAX_DEPTH || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const v of value) walkImages(v, visit, depth + 1);
    return;
  }
  const obj = value as Record<string, unknown>;
  if (typeof obj['url'] === 'string') visit(obj as { url: string });
  for (const v of Object.values(obj)) walkImages(v, visit, depth + 1);
}

/** Every `avatar:` subject key (`person.<okey>`, `org.<okey>`) the sections reference, deduplicated. */
export function collectAvatarKeys(sections: SectionDoc[]): string[] {
  const keys = new Set<string>();
  for (const s of sections) {
    walkImages(s.properties, (img) => {
      const ref = parseRenderImageRef(img.url);
      if (ref.kind === 'avatar') keys.add(ref.key);
    });
  }
  return [...keys];
}

/** The storage path of an `icon:` reference: `logo/<set>/<name>.svg` (default set `icons`), as getSvgIconUrl builds it. */
export function iconStoragePath(qualifiedName: string): string {
  const i = qualifiedName.indexOf(':');
  const [set, name] = i > 0 && i < qualifiedName.length - 1 ? [qualifiedName.slice(0, i), qualifiedName.slice(i + 1)] : ['icons', qualifiedName];
  return `logo/${set}/${name}.svg`;
}

function resolveUrl(url: string, avatarPaths: Map<string, string>): string {
  const ref = parseRenderImageRef(url);
  if (ref.kind === 'avatar') return avatarPaths.get(ref.key) ?? `logo/icons/${ref.key.split('.')[0]}.svg`;
  if (ref.kind === 'icon') return iconStoragePath(ref.key);
  if (ref.kind === 'empty') return '';   // also a bare 'avatar:' / 'icon:' without key: no image
  return url;
}

function cloneResolved(value: unknown, avatarPaths: Map<string, string>, depth = 0): unknown {
  if (depth > MAX_DEPTH || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => cloneResolved(v, avatarPaths, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = k === 'url' && typeof v === 'string' ? resolveUrl(v, avatarPaths) : cloneResolved(v, avatarPaths, depth + 1);
  }
  return out;
}

/**
 * Copies of `sections` with every `avatar:` url replaced by the subject's avatar storage path (else the model
 * type's default icon `logo/icons/<modelType>.svg`) and every `icon:` url by its icon path. Sections without
 * references are returned as they are.
 * @param avatarPaths subject key (`person.<okey>`) → storage path
 */
export function resolveImageRefs(sections: SectionDoc[], avatarPaths: Map<string, string>): SectionDoc[] {
  return sections.map((s) => {
    let has = false;
    // a bare 'avatar:' / 'icon:' counts too: it is resolved to no image
    walkImages(s.properties, (img) => { if (img.url.startsWith(AVATAR_PREFIX) || img.url.startsWith(ICON_PREFIX)) has = true; });
    return has ? { ...s, properties: cloneResolved(s.properties, avatarPaths) as SectionDoc['properties'] } : s;
  });
}
