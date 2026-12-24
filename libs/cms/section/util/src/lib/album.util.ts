import { AlbumConfig, CategoryListModel, DocumentModel, ImageConfig, ImageType } from "@okr/shared-models";
import { hasRendering, resolveRendering } from "@okr/content-document-util";
import { generateRandomString, normalizeAlbumStyle, resolveMimeType, sanitizeFileName } from "@okr/shared-util-core";
import { isSectionCtaUrl } from './section-cta.util';
// getBackgroundStyle moved to @okr/shared-util-core so shared-ui's image grid can use it too;
// re-exported here because callers (and their imports) still name it as an album helper.
export { getBackgroundStyle } from "@okr/shared-util-core";

/** Length of the random path segment — short enough to stay out of the way, long enough that
 * two members uploading in the same second do not collide (36^8 ≈ 2.8×10¹²  combinations). */
const UPLOAD_PATH_RANDOM_LENGTH = 8;

/**
 * A storage path for `fileName` under `basePath` that no concurrent upload can already be using.
 *
 * Uniqueness by CONSTRUCTION, not by probing: the previous approach (`uniqueUploadPath` /
 * `pathIsTaken`, now removed) asked Storage "is this path free?" and only added a suffix on a
 * hit. Two members uploading their own `IMG_0042.mov` into the same album folder at the same
 * moment could both get "free" back before either had written anything, both write the SAME
 * path, and the second upload silently overwrites the first one's bytes — after which the
 * transcoder's `where('fullPath','==',…).limit(1)` lookup resolves to an arbitrary one of the
 * two `docs` documents: one clip is never transcoded, the other's tile shows a poster over a
 * different video underneath. A leading random segment makes every path different up front, so
 * there is no window in which two uploads can agree on the same path — no round trip, no race.
 *
 * The sanitized original name stays in the path (readable in the bucket, keeps its extension for
 * `resolveMimeType` and the storage.rules extension gate); the human-readable name shown in the
 * UI comes from `DocumentModel.title`, which the caller sets from the unsanitized original file
 * name — see `AlbumStore.addFiles`.
 * @param basePath the folder the file is uploaded into (no trailing slash)
 * @param originalFileName the file's original (unsanitized) name
 * @returns `${basePath}/<random>-<sanitized fileName>`
 */
export function buildAlbumUploadPath(basePath: string, originalFileName: string): string {
  return `${basePath}/${generateRandomString(UPLOAD_PATH_RANDOM_LENGTH)}-${sanitizeFileName(originalFileName)}`;
}

/** Matches the random uniqueness prefix `buildAlbumUploadPath` puts in front of the file name. */
const UPLOAD_PATH_PREFIX = new RegExp(`^[0-9a-z]{${UPLOAD_PATH_RANDOM_LENGTH}}-`);

/**
 * The file name an album sorts and labels by: the original upload name (`title`), falling back to
 * the storage path's last segment with the random upload prefix stripped — documents written
 * before `title` was set carry the name only in their path.
 */
export function getAlbumFileName(doc: DocumentModel): string {
  const segment = doc.fullPath.split('/').pop() ?? doc.fullPath;
  return doc.title || segment.replace(UPLOAD_PATH_PREFIX, '');
}

/**
 * Order album documents by file name, naturally: `IMG_2` before `IMG_10`, case-insensitive.
 * Firestore cannot do this — it orders by `fullPath`, whose random prefix scatters the files of a
 * folder into an arbitrary order — so the album sorts client-side.
 */
export function compareByFileName(a: DocumentModel, b: DocumentModel): number {
  return getAlbumFileName(a).localeCompare(getAlbumFileName(b), undefined, { numeric: true, sensitivity: 'base' });
}

/**
 * Map a DocumentModel to the ImageConfig the album renders.
 * fullPath is the storage path — the imgix pipes/overlays expect exactly that.
 */
export function toImageConfig(doc: DocumentModel): ImageConfig {
  const fileName = doc.fullPath.split('/').pop() ?? doc.fullPath;
  const type = getDocumentImageType(doc.mimeType);
  const isVideo = type === ImageType.Video;
  // Private video (spec 1.82): the poster is a signed URL merged in by the album store.
  if (isPrivateVideo(doc)) {
    return {
      label: doc.title || fileName, type, url: '', actionUrl: '',
      altText: doc.altText || doc.title || fileName, overlay: '',
      documentKey: doc.okey, credit: doc.credit
    };
  }
  // Ein Video wird als sein Poster-Frame dargestellt: das Original ist für imgix nur ein
  // Byte-Strom (Spec §7.1), das jpg-Rendering dagegen ein gewöhnliches Bild. Fehlt es noch,
  // liefert resolveRendering den Originalpfad und `pending` trägt den Wartezustand.
  return {
    label: doc.title || fileName,
    type,
    url: isVideo ? resolveRendering(doc, 'jpg') : doc.fullPath,
    actionUrl: doc.url,
    altText: doc.altText || doc.title || fileName,
    overlay: '',
    documentKey: doc.okey,
    credit: doc.credit,
    ...(isVideo && !hasRendering(doc, 'mp4') ? { pending: true } : {})
  };
}

/**
 * A video whose original lives in the private bucket (spec 1.82). The transition rule: a video
 * that still carries an mp4 rendering is a legacy public-bucket video and plays as before; the
 * back-fill clears renderings when it moves the file, which flips it to private.
 */
export function isPrivateVideo(doc: DocumentModel): boolean {
  return getDocumentImageType(doc.mimeType) === ImageType.Video && !hasRendering(doc, 'mp4');
}

/** Video by resolved mime type — `File.type` alone is empty for a .mov in Chrome/Firefox. */
export function isVideoFileName(name: string, type: string): boolean {
  return resolveMimeType(name, type).startsWith('video/');
}

export function getDocumentImageType(mimeType: string): ImageType {
  if (mimeType.startsWith('image/')) return ImageType.Image;
  if (mimeType.startsWith('video/')) return ImageType.Video;
  if (mimeType.startsWith('audio/')) return ImageType.Audio;
  if (mimeType === 'application/pdf') return ImageType.Pdf;
  return ImageType.Doc;
}

/**
 * The page inside the app that tells more about an image of a fixed image list (AlbumConfig.images).
 * undefined = none: no link, or one that leads out of the app (a file's own download url, a website).
 */
export function albumDetailUrl(image: ImageConfig): string | undefined {
  const url = image.actionUrl?.trim() ?? '';
  return url.startsWith('/') && isSectionCtaUrl(url) ? url : undefined;
}

/** Whether a document is shown in an album with the given config. Images are always shown. */
export function isVisibleInAlbum(doc: DocumentModel, config: AlbumConfig): boolean {
  switch (getDocumentImageType(doc.mimeType)) {
    case ImageType.Image: return true;
    case ImageType.Pdf: return config.showPdfs;
    case ImageType.Video: return config.showVideos;
    case ImageType.StreamingVideo: return config.showStreamingVideos;
    case ImageType.Doc: return config.showDocs;
    default: return false;
  }
}

/** The 'album_style' category without the styles that are no longer offered (see normalizeAlbumStyle). */
export function selectableAlbumStyles(category: CategoryListModel): CategoryListModel {
  return { ...category, items: category.items.filter((item) => normalizeAlbumStyle(item.name) === item.name) };
}

/** The style after `current`, starting over at the end; an unknown `current` gives the first one. */
export function nextAlbumStyle(category: CategoryListModel, current: string): string {
  const names = selectableAlbumStyles(category).items.map((item) => item.name);
  if (names.length === 0) return normalizeAlbumStyle(current);
  return names[(names.indexOf(normalizeAlbumStyle(current)) + 1) % names.length];
}
