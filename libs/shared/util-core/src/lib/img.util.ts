/*
   utility functions to handle images.
   we use imgix for image handling.
   one single image in high resolution is uploaded to firebase storage.
   Firebase storage is linked as a source to imgix CDN and the images can be served from there.
*/
import { THUMBNAIL_SIZE } from "@okr/shared-constants";
import { BackgroundStyle, IMAGE_STYLE_SHAPE, ImageConfig, ImageStyle, ImageType } from "@okr/shared-models";
import { fileExtension, fileLogo, isAudio, isDocument, isImage, isPdf, isStreamingVideo, isVideo } from './file.util';
import { die, warn } from './log.util';


export function getImageType(fileName: string): ImageType {
  if (isImage(fileName)) return ImageType.Image;
  // we ignore the streaming video files *.ts as they are listed with the m3u8 file (as StreamingVideo)
  if (isVideo(fileName) && !fileName.endsWith('.ts')) return ImageType.Video;
  if (isStreamingVideo(fileName)) return ImageType.StreamingVideo;
  if (isAudio(fileName)) return ImageType.Audio;
  if (isPdf(fileName)) return ImageType.Pdf;
  if (isDocument(fileName)) return ImageType.Doc;
  return ImageType.Other;
}

/**
 * This method constructs a valid relative imgix url based on a given absolute or relative path.
 * If no path is given, an empty string will be returned.
 * If the path is absolute (probably already an imgix url), it will be returned as is.
 * Params are attached as query parameters if urlType === 'storage'.
 * Beware: the default params work with images only. Parameters for other file types (e.g. pdf) need to be added explicitely.
 * Beware: this only works with urlTypes http/https/assets/storage, but not with urlType=key.
 * @param path a mandatory absolute or relative path to an image
 * @param params the imgix query parameters (optional)
 * @returns a valid imgix url or AVATAR_URL if no path was given.
 */
/**
 * A URL the browser can load as is — never rewritten to imgix: absolute http(s), and local or inline
 * sources such as the iOS WebView's `capacitor://localhost/_capacitor_file_/…` (travel journal photos
 * live as files on the iPad, spec 1.113), `file:`, `blob:` and `data:`.
 */
const LOCAL_SCHEME = /^(capacitor|file|blob|data):/;
export function isDirectImageUrl(url: string | undefined): boolean {
  return !!url && (url.startsWith('https://') || url.startsWith('http://') || LOCAL_SCHEME.test(url));
}

/**
 * The imgix url of a stored image with the given params; a legacy absolute imgix url without a query
 * gets the params too (as the old thumbnail pipe did); any other direct url (http(s), and the `data:` of
 * a bundled icon, `blob:`, …) as is; '' for none. Resolve an image reference before calling this.
 */
export function toImgixImageUrl(url: string | undefined, imgixBaseUrl: string, params: string): string {
  if (!url) return '';
  if (imgixBaseUrl && url.startsWith(`${imgixBaseUrl}/`) && !url.includes('?')) return `${url}?${params}`;
  if (isDirectImageUrl(url)) return url;
  return `${imgixBaseUrl}/${url}?${params}`;
}

export function getImgixUrl(path: string | undefined, params = 'auto=compress,enhance'): string {
  if (!path || path.length === 0) return '';
  if (LOCAL_SCHEME.test(path)) return path; // a local file or inline image is loaded as is
  const _path = fixHttpUrl(path) ?? die('img.util.getImgixUrl -> path is undefined'); // http -> https
  const _urlType = checkUrlType(_path);
  switch (_urlType) {
    case 'imgix':
    case 'https': return _path;
    // A literal space in the path breaks srcset parsing (the browser splits candidates on
    // whitespace), so the image silently fails to load even though the URL works in src.
    case 'assets': return encodeURI(_path);
    case 'storage': return encodeURI(_path) + '?' + params;
    // A 'key' (or anything unrecognised) is not renderable here. This runs inside template
    // computeds, so throwing would tear down the whole view for one bad url -> warn + empty.
    default:
      warn('img.util.getImgixUrl -> invalid url type: ' + _urlType + ' (path: ' + _path + ')');
      return '';
  }
}

/**
 * Prepends the imgix base URL to a storage path ('tenant/…', 'general/…', 'logo/…'); absolute, local and
 * asset urls come back unchanged. Expects the result of getImgixUrl or a raw resolved url.
 */
export function toAbsoluteImageUrl(url: string, imgixBaseUrl: string): string {
  return !LOCAL_SCHEME.test(url) && checkUrlType(url) === 'storage' ? `${imgixBaseUrl}/${url}` : url;
}

export function getImgixUrlWithAutoParams(path: string, imgixParams?: string): string {
  const params = imgixParams ?? getImgixParamsByExtension(path);
  return getImgixUrl(path, params);
}

/**
 * The full url of an image path stored in `app-config` (or a page), or '' when none is stored: the bare imgix host
 * answers with a web page, which the browser shows as a broken image.
 */
export function getConfigImageUrl(imgixBaseUrl: string, path: string | undefined | null, imgixParams?: string): string {
  const trimmed = typeof path === 'string' ? path.trim() : '';
  const url = trimmed === '' ? '' : getImgixUrlWithAutoParams(trimmed, imgixParams);
  return url === '' ? '' : `${imgixBaseUrl}/${url}`;
}

/**
 * The logo to show before `app-config` has loaded (the boot splash). `logoUrl` names the tenant's master freely, so
 * its path cannot be guessed; `pnpm logo:gen` writes this raster under the same path for every tenant app.
 */
export function getBootLogoPath(tenantId: string): string {
  return `tenant/${tenantId}/logo/logo-master.png`;
}

export type UrlType = 'https' | 'http' | 'assets' | 'storage' | 'imgix' | 'key';

// imgix: an absolute, external imgix URL
// https: an absolute, external https URL
// http:  an insecure absolute http URL
// assets: a relative path to an asset in the assets folder
// storage: a relative path to a file in the storage
// a key (this will be converted into tenant/slug/key/DOCUMENT_DIR in document.util)
export function checkUrlType(url: string | undefined): UrlType | undefined {
  if (!url || url.length === 0) {
    warn('img.util.checkUrlType -> url is undefined');
    return undefined;
  }
  // Require the path separator so a look-alike host (e.g. https://bkaiser.imgix.net.evil.com)
  // is not misclassified as an imgix URL (CodeQL js/incomplete-url-substring-sanitization).
  if (url.startsWith('https://bkaiser.imgix.net/')) {
    return 'imgix';
  } else if (url.startsWith('https://')) {
    return 'https';
  } else if (url.startsWith('http://')) {
    return 'http';
  } else if (url.startsWith('assets/')) {
    return 'assets';
  } else if (url.startsWith('tenant') || url.startsWith('general/') || url.startsWith('logo/')) {
    // general/ is the shared, tenant-less area: coats of arms and flags (location avatars);
    // logo/ holds the default icons (logo/icons/person.svg, the fallback of an uncached avatar reference)
    return 'storage';
  } else {
    return 'key';
  }
}

/**
 * Checks whether a url is using http protocol. If so, it prints a warning and replaces http with https.
 * @param url the source url
 * @returns the fixed url
 */
export function fixHttpUrl(url: string | undefined): string | undefined {
  if (!url || url.length === 0) return undefined;
  if (url.startsWith('http://')) {
    warn('path is an insecure absolute URL. This is not allowed; protocol is replaced with https.');
    url = 'https://' + url.substring(7);
  }
  return url;
}

/**
 * Creates the thumbnail url for any file type.
 * If the file is an image or pdf, the thumbnail is created using imgix.
 * If the file is neither an image nor a pdf, the url to its file type icon is returned. 
 * @param path 
 * @param width 
 * @param height 
 * @returns 
 */
export function getThumbnailUrl(path: string, width: string, height: string): string {
  const params = getSizedImgixParamsByExtension(path, width, height);
  if (params.length === 0) {   // neither image nor pdf -> return path to file icon
    const extension = fileExtension(path);
    return fileLogo(extension);
  } else {
    return getImgixUrl(path, params);
  }
}

/**
 * Returns the imgix parameters for an image or pdf file with a given width and height.
 * @param pathOrExtension the path or extension of a file
 * @param width the width of the image
 * @param height the height of the image
 * @returns the imgix parameters for images and pdfs, or an empty string for other file types
 */
export function getSizedImgixParamsByExtension(pathOrExtension: string | undefined, width: string, height: string): string {
  if (!pathOrExtension || pathOrExtension.length === 0) return '';
  // an aspect-ratio crop only makes sense for two pixel sizes; '100%' / 'auto' keep the image's own ratio
  const w = toPixelNumber(width);
  const h = toPixelNumber(height);
  const arParams = w !== undefined && h !== undefined ? `ar=${w}:${h}` : '';
  const params = getImgixParamsByExtension(pathOrExtension);
  if (isPdf(pathOrExtension)) {
    return arParams ? params + '&' + arParams : params;
  }
  if (isImage(pathOrExtension)) {
    return arParams ? arParams + '&' + params : params;
  }
  return '';
}

/**
 * Reads a css size as a pixel number: '300' and '300px' give 300; '100%', '50vw', 'auto' and empty give
 * undefined, because they are not a fixed pixel size.
 */
export function toPixelNumber(value: string | number | undefined): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : undefined;
  const m = value?.trim().match(/^(\d+(?:\.\d+)?)(px)?$/);
  if (!m) return undefined;
  const n = parseFloat(m[1]);
  return n > 0 ? n : undefined;
}

/**
 * Builds the imgix text-overlay parameters, placed per `style.captionPosition` (top/middle/bottom) and
 * `style.captionAlign` (left/center/right)
 * (an image baked by imgix cannot place text outside itself, so 'top'/'bottom' map onto the edges).
 *
 * The text is {@link buildOverlayText} (Untertitel, then Quelle). Nothing is rendered when the style's
 * captionPosition is 'none' (the default) or the image has neither.
 *
 * Returns an empty string when there is nothing to render (so callers can append
 * it unconditionally, e.g. `params + (overlay ? '&' + overlay : '')`).
 *
 * @param image the image configuration (credit, overlay)
 * @param style the image style (captionPosition, captionAlign)
 * @returns imgix `txt*` params (without a leading separator), or '' when empty
 */
export function buildOverlayParams(image: ImageConfig, style: ImageStyle): string {
  if ((style.captionPosition ?? 'none') === 'none') return '';
  const text = buildOverlayText(image);
  if (text.length === 0) return '';
  // bottom-left aligned white text with a shadow for readability over any background.
  const encoded = encodeURIComponent(text);
  const position = style.captionPosition;
  const vertical = position === 'top' || position === 'top-overlay' ? 'top' : position === 'middle-overlay' ? 'middle' : 'bottom';
  const horizontal = style.captionAlign ?? 'left';
  return `txt=${encoded}&txt-align=${vertical},${horizontal}&txt-color=ffffff&txt-size=14&txt-pad=15&txt-shad=6`;
}

/** the caption of an image: the main line and, below it, the attribution (Quelle) */
export interface ImageCaption {
  text: string;
  source: string;
}

/**
 * Builds the caption (Untertitel) of an image:
 * a) the Untertitel set on the image itself (`image.overlay`) — with the Quelle (`image.credit`)
 *    as a second line when both exist;
 * b) otherwise the Quelle of the image;
 * c) otherwise the first non-empty fallback, in order — the article passes its section subtitle,
 *    then its section title.
 *
 * Whether and where the caption appears is the style's `captionPosition`; this only decides the text.
 *
 * @param image the image (overlay, credit)
 * @param fallbacks texts to use when the image has neither, in order of preference
 * @returns the caption; `text` is '' when there is nothing to show
 */
export function buildImageCaption(image: ImageConfig | undefined, fallbacks: (string | undefined)[] = []): ImageCaption {
  const own = image?.overlay?.trim() ?? '';
  const credit = image?.credit?.trim() ?? '';
  if (own) return { text: own, source: credit };
  if (credit) return { text: credit, source: '' };
  const fallback = fallbacks.map(t => t?.trim() ?? '').find(t => t.length > 0) ?? '';
  return { text: fallback, source: '' };
}

/**
 * The caption of an image as one string (Untertitel and Quelle on separate lines), for the viewers
 * (zoom, slider) and the imgix text overlay. Uses rules a) and b) of {@link buildImageCaption}; the
 * section fallbacks only apply inside the section itself.
 *
 * @param image the image (overlay, credit)
 * @returns the caption text, or '' when the image has neither an Untertitel nor a Quelle
 */
export function buildOverlayText(image: ImageConfig | undefined): string {
  const caption = buildImageCaption(image);
  return [caption.text, caption.source].filter(t => t.length > 0).join('\n');
}

/**
 * Appends the style's free imgix parameters to an imgix url. They come after the generated ones,
 * so they can add effects (sat=-100, blur=20, …). Urls not served by imgix are returned unchanged.
 *
 * @param url the image url (absolute imgix url, possibly with a query)
 * @param extra the style's imgIxParams, with or without a leading '?' / '&'
 */
export function appendImgixParams(url: string, extra: string | undefined): string {
  const params = extra?.trim().replace(/^[?&]+/, '') ?? '';
  if (!params || !url || !/\.imgix\.net\//.test(url)) return url;
  return url + (url.includes('?') ? '&' : '?') + params;
}

/** above this average luminance (0..1) a caption band counts as light and gets dark text */
export const CAPTION_LIGHT_LUMINANCE = 0.55;

/**
 * Builds the imgix url that reports the average brightness of the band an overlay caption covers:
 * `rect` crops to the band in relative values — 20 % of the height at the top, middle or bottom, and the
 * left, middle or right third of the width (where the aligned text mostly sits); `palette=json` makes
 * imgix answer with JSON that carries `average_luminance`.
 *
 * Only overlay positions are measured; captions above/below the image sit on the page.
 *
 * @param absoluteImageUrl the absolute imgix url of the image (any query is dropped)
 * @param style the image style (captionPosition, captionAlign)
 * @returns the palette url, or undefined when nothing is to be measured
 */
export function getCaptionLuminanceUrl(absoluteImageUrl: string, style: ImageStyle | undefined): string | undefined {
  const position = style?.captionPosition ?? 'none';
  const y = position === 'top-overlay' ? 0 : position === 'middle-overlay' ? 0.4 : position === 'bottom-overlay' ? 0.8 : undefined;
  if (y === undefined) return undefined;
  const base = absoluteImageUrl.split('?')[0];
  if (!/^https:\/\/[^/]+\.imgix\.net\//.test(base)) return undefined;
  const align = style?.captionAlign ?? 'left';
  const x = align === 'center' ? 0.33 : align === 'right' ? 0.66 : 0;
  return `${base}?rect=${x},${y},0.34,0.2&palette=json&colors=1`;
}

/**
 * Decides the caption tone from the measured band brightness: 'light' band → dark text,
 * 'dark' band → white text. Without a measurement it stays 'dark' (white text on the dark
 * gradient), which is readable on any image.
 */
export function getCaptionTone(luminance: number | undefined): 'light' | 'dark' {
  return typeof luminance === 'number' && luminance > CAPTION_LIGHT_LUMINANCE ? 'light' : 'dark';
}

/** a plain number ('4', '2.5') is read as px; anything else is passed through as a css value */
export function toCssLength(value: string | undefined): string | undefined {
  const v = value?.trim();
  if (!v) return undefined;
  return /^\d+(\.\d+)?$/.test(v) ? v + 'px' : v;
}

/**
 * Builds the frame of an image from the style's border and borderRadius.
 * A border without a line style (legacy '1px') draws nothing, exactly as before; the default
 * for new sections is '1px solid'. A unitless radius (legacy '4') is read as px.
 *
 * @param style the image style (border, borderRadius)
 * @returns border and border-radius for `[ngStyle]`; empty when neither is set
 */
export function getImageFrameCss(style: ImageStyle | undefined): Record<string, string> {
  const css: Record<string, string> = {};
  const border = toCssLength(style?.border);
  if (border) css['border'] = border;
  const radius = toCssLength(style?.borderRadius);
  if (radius) css['border-radius'] = radius;
  return css;
}

/** css font-size of an image caption when the style does not set one */
export const DEFAULT_CAPTION_SIZE = '0.8rem';

/**
 * Builds the inline css of an image caption from the style's captionSize, captionStyle and captionAlign.
 * Legacy styles without these fields get the defaults (0.8rem, italic, left).
 *
 * @param style the image style (captionSize, captionStyle)
 * @returns font-size, font-style, font-weight and text-align for `[ngStyle]`
 */
export function getCaptionCss(style: ImageStyle | undefined): Record<string, string> {
  const size = style?.captionSize?.trim() || DEFAULT_CAPTION_SIZE;
  const captionStyle = style?.captionStyle ?? 'italic';
  return {
    'font-size': size,
    'font-style': captionStyle === 'italic' || captionStyle === 'bold-italic' ? 'italic' : 'normal',
    'font-weight': captionStyle === 'bold' || captionStyle === 'bold-italic' ? '600' : 'normal',
    'text-align': style?.captionAlign ?? 'left',
  };
}

/**
 * The subset of an imgix `fm=json` response that can carry an attribution.
 *
 * Note that the dedicated *credit line* is an IPTC field, not an EXIF one: EXIF defines
 * only `Artist` (0x013B) and `Copyright` (0x8298), and both are TIFF tags — which is why
 * imgix reports them under `TIFF` rather than `Exif`. imgix also normalises the IPTC field
 * names, e.g. IIM `By-line` is returned as `Byline` and may hold several creators.
 */
export interface ImageCreditMetaData {
  IPTC?: {
    Credit?: string;             // IIM 2:110 — the credit/provider line, e.g. "Keystone"
    Byline?: string | string[];  // IIM 2:80  — the creator(s) of the image
    CopyrightNotice?: string;    // IIM 2:116
    Copyright?: string;          // as reported by imgix for some files
    Source?: string;             // IIM 2:115 — the original owner of the rights
  };
  TIFF?: {
    Artist?: string;             // EXIF/TIFF 0x013B
    Copyright?: string;          // EXIF/TIFF 0x8298
  };
}

/** the length ImageConfig.credit is capped at in the editors; some copyright notices are essays */
const MAX_CREDIT_LENGTH = 150;

/**
 * Extracts an attribution string from the IPTC/EXIF metadata of an imgix `fm=json` response.
 *
 * Which key holds the attribution varies by how the file was produced, and no single key is
 * dependable — imgix's own sample images never populate `IPTC.Credit` at all. So this walks a
 * priority list and takes the first non-empty value rather than betting on one field:
 * the explicit credit line, then the creator, then the copyright/source fallbacks, then the
 * EXIF/TIFF equivalents. Multiple `Byline` creators are joined.
 *
 * Most photos carry nothing at all (phone cameras write no attribution), so an empty result is
 * the normal case and must never be treated as a failure.
 *
 * @param data the parsed imgix `fm=json` response, or undefined
 * @returns the attribution, trimmed and capped at 150 chars, or '' when the file carries none
 */
export function extractCredit(data: ImageCreditMetaData | undefined): string {
  if (!data) return '';
  const iptc = data.IPTC;
  const tiff = data.TIFF;
  const byline = Array.isArray(iptc?.Byline) ? iptc?.Byline.join(', ') : iptc?.Byline;
  const candidates = [
    iptc?.Credit,
    byline,
    iptc?.CopyrightNotice,
    iptc?.Copyright,
    iptc?.Source,
    tiff?.Artist,
    tiff?.Copyright
  ];
  for (const candidate of candidates) {
    const value = typeof candidate === 'string' ? candidate.trim() : '';
    if (value.length > 0) return value.slice(0, MAX_CREDIT_LENGTH);
  }
  return '';
}

/**
 * Returns the default imgix parameters for an image or pdf file.
 * @param pathOrExtension the path or extension of a file
 * @returns the imgix parameters for images and pdfs, or an empty string for other file types
 */
export function getImgixParamsByExtension(pathOrExtension: string): string {
  if (isPdf(pathOrExtension)) {
    return 'page=1';
  }
  if (isImage(pathOrExtension)) {
    return isGif(pathOrExtension) ? IMGIX_GIF_PARAMS : 'auto=format,compress,enhance&fit=crop';
  }
  return '';
}

/**
 * GIFs get no `auto=format`/`compress`/`enhance`: with `auto=format` imgix serves an animated GIF as AVIF to Safari
 * 16.4+, which draws animated GIFs with transparency wrongly (imgix docs, auto=format). Served as GIF, every browser
 * plays the animation; `w=`/`ar=`/`fit=crop` still resize it.
 */
export const IMGIX_GIF_PARAMS = 'fit=crop';

/** True for a path, url or bare extension that names a GIF ('a.gif', 'A.GIF?x=1', 'gif'). */
export function isGif(pathOrExtension: string | undefined): boolean {
  const name = (pathOrExtension ?? '').split(/[?#]/)[0].trim().toLowerCase();
  return name === 'gif' || name.endsWith('.gif');
}

/**
* Adds imgix parameter to the given path.
* The parameters are different for images and pdfs.
* For Images, face recognition is the default (to be used in person avatars)
* This functionality is using imgix.
*/
export function addImgixParams(path: string, size: number, withFaceReco = true): string {
  let params = '';
  if (isPdf(path)) {
    params = 'page=1&ar=1:1';
  }
  if (isImage(path)) {
    if (withFaceReco) {
      params = 'w=' + size + '&h=' + size + '&fit=crop&crop=faces';
      // older implementations: 
      // 
      // '&fit=clamp&auto=compress,enhance'
      // '&fit=facearea&faceindex=2&facepad=1.5&mask=ellipse'
    } else {
      params = 'auto=format,compress,enhance&ar=1:1&fit=clamp'
    }
  }
  return getImgixUrl(path, params);
}

/**
 * Map what an image reference may hold onto something Firebase Storage's `ref()` accepts.
 * `ref()` throws `storage/invalid-url` for any other http(s) URL, so callers must map first:
 * - a relative storage path (the normal case) is returned as is,
 * - gs:// and firebasestorage download URLs are understood by ref() directly,
 * - an imgix URL (https://<x>.imgix.net/tenant%2Fscs%2F...) mirrors the default bucket,
 *   so its decoded pathname (query string dropped) is the storage path,
 * - anything else (empty, external URL) has no storage object: undefined.
 * @param url the stored image/file reference
 * @param imgixBaseUrl the tenant's imgix base url (for imgix sources on a custom domain)
 */
export function toStoragePath(url: string | undefined, imgixBaseUrl?: string): string | undefined {
  const value = (url ?? '').trim();
  if (!value) return undefined;
  if (value.startsWith('gs://')) return value;
  if (!/^https?:\/\//.test(value)) return value;
  try {
    const parsed = new URL(value);
    if (parsed.hostname === 'firebasestorage.googleapis.com') return value;
    const isImgix = parsed.hostname.endsWith('.imgix.net')
      || (!!imgixBaseUrl && value.startsWith(imgixBaseUrl));
    if (!isImgix) return undefined;
    const path = decodeURIComponent(parsed.pathname).replace(/^\/+/, '');
    return path || undefined;
  } catch {
    return undefined;
  }
}

export const IMGIX_PDF_PARAMS = 'page=1';
export const IMGIX_JPG_PARAMS = 'fm=jpg&auto=format,compress,enhance&fit=crop';
export const IMGIX_THUMBNAIL_PARAMS = `fm=jpg&width=${THUMBNAIL_SIZE}&height=${THUMBNAIL_SIZE}&auto=format,compress,enhance&fit=crop`;
export const IMGIX_JSON_PARAMS = 'fm=json';

export function getImgixJpgUrl(url: string, imgixBaseUrl: string): string {
  if (url.startsWith(imgixBaseUrl)) return `${url}?${IMGIX_THUMBNAIL_PARAMS}`;
  return `${imgixBaseUrl}/${url}?${IMGIX_JPG_PARAMS}`;
}

export function getImgixPdfUrl(url: string, imgixBaseUrl: string): string {
  if (url.startsWith(imgixBaseUrl)) return `${url}?${IMGIX_THUMBNAIL_PARAMS}`;
  return `${imgixBaseUrl}/${url}?${IMGIX_PDF_PARAMS}`;
}

export function getImgixThumbnailUrl(url: string, imgixBaseUrl: string): string {
  if (url.startsWith(imgixBaseUrl)) return `${url}?${IMGIX_THUMBNAIL_PARAMS}`;
  return `${imgixBaseUrl}/${url}?${IMGIX_THUMBNAIL_PARAMS}`;
}

export function getImgixJsonUrl(url: string, imgixBaseUrl: string): string {
  if (url.startsWith(imgixBaseUrl)) return `${url}?${IMGIX_THUMBNAIL_PARAMS}`;
  return `${imgixBaseUrl}/${url}?${IMGIX_JSON_PARAMS}`;
}

/**
 * The CSS background declaration for one album/grid tile: the imgix url sized for the tile plus
 * whatever overlay the ImageStyle asks for. Lives here rather than with the album so that both
 * the CMS album section and the shared image grid build tiles the same way.
 */
export function getBackgroundStyle(imgixBaseUrl: string, imageStyle: ImageStyle, url: string, image?: ImageConfig): BackgroundStyle {
  if (isDirectImageUrl(url)) {
    // quoted: a direct URL (signed, capacitor://) may carry characters that end an unquoted url()
    return { 'background-image': `url("${url.replace(/["\\]/g, '\\$&')}")`, 'min-height': '200px', 'background-size': 'cover', 'background-position': 'center', 'border': '1px' };
  }
  if (!imageStyle.width || !imageStyle.height) die('album.util.getBackgroundStyle: image width and height must be set');
  const sizeParams = getSizedImgixParamsByExtension(url, imageStyle.width, imageStyle.height);
  const overlayParams = image ? buildOverlayParams(image, imageStyle) : '';
  const params = overlayParams ? sizeParams + '&' + overlayParams : sizeParams;
  const fullUrl = `${imgixBaseUrl}/${url}?${params}`;
  return {
    'background-image': `url(${fullUrl})`,
    'min-height': '200px',
    'background-size': 'cover',
    'background-position': 'center',
    'border': '1px'
  };
}

/**
 * Background for a video poster that is already a complete, signed URL (spec 1.82). Must not go
 * through `getBackgroundStyle`, which prefixes the public imgix host and appends params — both
 * would break the signature.
 */
export function getPosterStyle(url: string): BackgroundStyle {
  return {
    'background-image': `url(${url})`,
    'min-height': '200px',
    'background-size': 'cover',
    'background-position': 'center',
    'border': '1px'
  };
}

/**
 * The URL of a default icon from the imgix icon set (`logo/icons/<name>.svg`), e.g. the generic
 * avatar `other` that `<img okrImg>` falls back to.
 */
export function getDefaultIconUrl(imgixBaseUrl: string, icon = 'other'): string {
  return `${imgixBaseUrl}/logo/icons/${icon}.svg`;
}

/**
 * The source an `<img okrImg>` switches to after a load error, or `undefined` to give up.
 * It gives up when the failed source already is the fallback, so a broken fallback never loops.
 * Both URLs must be absolute (`HTMLImageElement.src` always is).
 */
export function getImgFallbackSrc(failedSrc: string, fallback: string | undefined): string | undefined {
  if (!fallback || failedSrc === fallback) return undefined;
  return fallback;
}

/**
 * Collage layout for an album (spec 1.113 §9.3, «one large + two small»), on a 3-column grid:
 * 1 image fills the width; 2 → large + tall; 3 → large 2×2 + two 1×1 beside it. More images repeat the
 * 3-pattern; a remainder of 1 spans the full width, a remainder of 2 is 2×1 + 1×1. No gaps.
 */
export interface CollageTile { index: number; colSpan: 1 | 2 | 3; rowSpan: 1 | 2 }

export function collageTiles(count: number): CollageTile[] {
  if (count <= 0) return [];
  if (count === 1) return [{ index: 0, colSpan: 3, rowSpan: 2 }];
  if (count === 2) return [{ index: 0, colSpan: 2, rowSpan: 2 }, { index: 1, colSpan: 1, rowSpan: 2 }];
  const tiles: CollageTile[] = [];
  let i = 0;
  while (count - i >= 3) {
    tiles.push({ index: i, colSpan: 2, rowSpan: 2 }, { index: i + 1, colSpan: 1, rowSpan: 1 }, { index: i + 2, colSpan: 1, rowSpan: 1 });
    i += 3;
  }
  if (count - i === 1) tiles.push({ index: i, colSpan: 3, rowSpan: 1 });
  if (count - i === 2) tiles.push({ index: i, colSpan: 2, rowSpan: 1 }, { index: i + 1, colSpan: 1, rowSpan: 1 });
  return tiles;
}

/**
 * The complete image style of a stored partial (spec 1.171 D1b): every field the partial lacks, or holds
 * as `undefined`, takes its value from IMAGE_STYLE_SHAPE. A missing style resolves to the defaults.
 * Returns a new object; neither the partial nor the shape is changed.
 */
export function resolveImageStyle(style: Partial<ImageStyle> | undefined): ImageStyle {
  const resolved: ImageStyle = { ...IMAGE_STYLE_SHAPE };
  if (!style) return resolved;
  for (const [key, value] of Object.entries(style)) {
    if (value !== undefined) (resolved as unknown as Record<string, unknown>)[key] = value;
  }
  return resolved;
}

/**
 * The part of an image style that differs from IMAGE_STYLE_SHAPE (spec 1.171 D1b) — what an article
 * stores. Fields equal to their default and `undefined` fields are left out; fields the shape does not
 * know are kept. Returns undefined when nothing differs, so the caller can drop the style altogether.
 */
export function compactImageStyle(style: Partial<ImageStyle> | undefined): Partial<ImageStyle> | undefined {
  if (!style) return undefined;
  const defaults = IMAGE_STYLE_SHAPE as unknown as Record<string, unknown>;
  const compact: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(style)) {
    if (value === undefined || value === defaults[key]) continue;
    compact[key] = value;
  }
  return Object.keys(compact).length > 0 ? compact as Partial<ImageStyle> : undefined;
}

/**
 * The album style to show for a stored one: the text-only list is gone (2026-12), an album or a link that
 * still names it gets the list with thumbnails. Empty = grid.
 */
export function normalizeAlbumStyle(albumStyle: string | undefined): string {
  return albumStyle === 'list' ? 'avatar' : albumStyle || 'grid';
}
