/** Colour profile matrices and the vendor blob: long number lists that tell a reader nothing. */
const HIDDEN_EXIF_TAGS: ReadonlySet<string> = new Set([
  'bluematrixcolumn', 'bluetrc', 'greenmatrixcolumn', 'greentrc', 'makernote', 'mediawhitepoint', 'redmatrixcolumn', 'redtrc',
]);

/** Whether an EXIF tag is worth showing in the image details; the tag name is matched case-insensitively. */
export function isVisibleExifTag(tag: string): boolean {
  return !HIDDEN_EXIF_TAGS.has(tag.toLowerCase());
}
