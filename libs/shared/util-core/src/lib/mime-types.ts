/**
 * The file types the app knows, as `[mime type, extensions]`: the first extension is the one
 * {@link mimeTypeToExtension} returns, every extension maps back to the type.
 *
 * A curated copy of the `mime` package's table (generated from mime 4, same values), kept here
 * because the package ships every registered type — 12 KB gzip in each app's startup bundle for
 * a few dozen types we ever see. mime-types.spec.ts checks each row against the package.
 * An extension missing here resolves to '' (callers fall back to a generic file); add it when
 * a new kind of file must be recognised.
 */
export const MIME_TYPE_TABLE: readonly (readonly [string, string])[] = [
  ['application/epub+zip', 'epub'],
  ['application/geo+json', 'geojson'],
  ['application/gpx+xml', 'gpx'],
  ['application/gzip', 'gz'],
  ['application/java-archive', 'jar'],
  ['application/json', 'json'],
  ['application/msword', 'doc dot'],
  ['application/octet-stream', 'bin pkg exe dmg iso'],
  ['application/pdf', 'pdf'],
  ['application/rtf', 'rtf'],
  ['application/vnd.amazon.ebook', 'azw'],
  ['application/vnd.apple.keynote', 'key'],
  ['application/vnd.apple.mpegurl', 'm3u8'],
  ['application/vnd.apple.numbers', 'numbers'],
  ['application/vnd.apple.pages', 'pages'],
  ['application/vnd.google-earth.kml+xml', 'kml'],
  ['application/vnd.google-earth.kmz', 'kmz'],
  ['application/vnd.ms-excel', 'xls xlt'],
  ['application/vnd.ms-fontobject', 'eot'],
  ['application/vnd.ms-outlook', 'msg'],
  ['application/vnd.ms-powerpoint', 'ppt pps'],
  ['application/vnd.oasis.opendocument.graphics', 'odg'],
  ['application/vnd.oasis.opendocument.presentation', 'odp'],
  ['application/vnd.oasis.opendocument.spreadsheet', 'ods'],
  ['application/vnd.oasis.opendocument.text', 'odt'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
  ['application/vnd.openxmlformats-officedocument.presentationml.slideshow', 'ppsx'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.template', 'xltx'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.template', 'dotx'],
  ['application/vnd.rar', 'rar'],
  ['application/vnd.visio', 'vsd vsdx'],
  ['application/x-7z-compressed', '7z'],
  ['application/x-abiword', 'abw'],
  ['application/x-bzip', 'bz'],
  ['application/x-bzip2', 'bz2'],
  ['application/x-csh', 'csh'],
  ['application/x-latex', 'latex'],
  ['application/x-perl', 'pl'],
  ['application/x-sh', 'sh'],
  ['application/x-tar', 'tar'],
  ['application/x-tcl', 'tcl'],
  ['application/x-tex', 'tex'],
  ['application/x-texinfo', 'texinfo texi'],
  ['application/xhtml+xml', 'xhtml'],
  ['application/xml', 'xml'],
  ['application/zip', 'zip'],
  ['audio/aac', 'adts aac'],
  ['audio/midi', 'mid midi'],
  ['audio/mp4', 'm4a'],
  ['audio/mpeg', 'mpga mp3'],
  ['audio/ogg', 'oga ogg opus'],
  ['audio/wav', 'wav'],
  ['audio/webm', 'weba'],
  ['audio/x-flac', 'flac'],
  ['audio/x-ms-wma', 'wma'],
  ['font/otf', 'otf'],
  ['font/ttf', 'ttf'],
  ['font/woff', 'woff'],
  ['font/woff2', 'woff2'],
  ['image/avif', 'avif'],
  ['image/bmp', 'bmp'],
  ['image/gif', 'gif'],
  ['image/heic', 'heic'],
  ['image/heif', 'heif'],
  ['image/jpeg', 'jpg jpeg jpe'],
  ['image/jxl', 'jxl'],
  ['image/png', 'png'],
  ['image/svg+xml', 'svg svgz'],
  ['image/tiff', 'tif tiff'],
  ['image/vnd.microsoft.icon', 'ico'],
  ['image/webp', 'webp'],
  ['message/rfc822', 'eml'],
  ['text/calendar', 'ics'],
  ['text/css', 'css'],
  ['text/csv', 'csv'],
  ['text/html', 'html htm'],
  ['text/javascript', 'js mjs'],
  ['text/markdown', 'md markdown'],
  ['text/plain', 'txt text log'],
  ['text/tab-separated-values', 'tsv'],
  ['text/troff', 't roff man'],
  ['text/vcard', 'vcard'],
  ['text/x-vcard', 'vcf'],
  ['text/yaml', 'yaml yml'],
  ['video/3gpp', '3gp'],
  ['video/3gpp2', '3g2'],
  ['video/mp2t', 'ts'],
  ['video/mp4', 'mp4'],
  ['video/mpeg', 'mpeg mpg'],
  ['video/ogg', 'ogv'],
  ['video/quicktime', 'qt mov'],
  ['video/webm', 'webm'],
  ['video/x-flv', 'flv'],
  ['video/x-m4v', 'm4v'],
  ['video/x-matroska', 'mkv'],
  ['video/x-ms-wmv', 'wmv'],
  ['video/x-msvideo', 'avi'],
];

const EXTENSION_TO_TYPE = new Map<string, string>();
const TYPE_TO_EXTENSION = new Map<string, string>();
for (const [type, extensions] of MIME_TYPE_TABLE) {
  const list = extensions.split(' ');
  TYPE_TO_EXTENSION.set(type, list[0]);
  for (const ext of list) EXTENSION_TO_TYPE.set(ext, type);
}

/**
 * The mime type of a path, a file name or a bare extension ('photo.JPG', 'a/b.pdf', 'pdf'),
 * or null when unknown. Same rules as mime's getType: a path without an extension is unknown.
 */
export function extensionToMimeType(path: string): string | null {
  if (typeof path !== 'string') return null;
  const last = path.replace(/^.*[/\\]/s, '').toLowerCase();
  const ext = last.replace(/^.*\./s, '');
  const hasPath = last.length < path.length;
  const hasDot = ext.length < last.length - 1;
  if (!hasDot && hasPath) return null;
  return EXTENSION_TO_TYPE.get(ext) ?? null;
}

/** The usual extension of a mime type ('image/jpeg' → 'jpg'), parameters ignored, or null when unknown. */
export function mimeTypeToExtension(type: string): string | null {
  if (typeof type !== 'string') return null;
  const bare = type.split(';')[0];
  return (bare && TYPE_TO_EXTENSION.get(bare.trim().toLowerCase())) ?? null;
}
