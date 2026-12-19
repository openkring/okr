/** Spec 1.228 §5, rules W1-W9 (ransomware) and C1-C4 (infrastructure changes). Pure; the functions feed them counters and bytes. */

export type RansomwareRuleId =
  | 'massWipe' | 'massOverwrite' | 'encryptedContent' | 'recoveryTampering' | 'iamChange' | 'exfiltration' | 'canary';

export const RANSOMWARE_RULE_IDS: readonly RansomwareRuleId[] = [
  'massWipe', 'massOverwrite', 'encryptedContent', 'recoveryTampering', 'iamChange', 'exfiltration', 'canary',
];

/** W1 `massWipe` (not `massDelete`: that is X1), W2, W3, W4, W5, W6, W9. */
export const RANSOMWARE_RULE_SCORES: Readonly<Record<RansomwareRuleId, number>> = {
  massWipe: 90, massOverwrite: 70, encryptedContent: 90, recoveryTampering: 100, iamChange: 90, exfiltration: 80, canary: 100,
};

export type InfraRuleId = 'rulesRelease' | 'functionDeploy' | 'secretChange' | 'appCheckChange';

export const INFRA_RULE_IDS: readonly InfraRuleId[] = ['rulesRelease', 'functionDeploy', 'secretChange', 'appCheckChange'];

/** C1, C2, C3, C4. */
export const INFRA_RULE_SCORES: Readonly<Record<InfraRuleId, number>> = {
  rulesRelease: 60, functionDeploy: 60, secretChange: 70, appCheckChange: 70,
};

/** Per writer (Firestore) or per bucket (Storage) within one 10-minute bucket. */
export const WIPE_THRESHOLDS = { deletes: 50, overwrites: 100, encrypted: 5, storage: 100, windowMin: 10 } as const;
/** W1 for a slow wipe: deletes and archives of one writer on one day (UTC). Raises, never locks: an admin may be tidying up. */
export const WIPE_DAY_DELETES = 300;

/** W1 project part and W6 (hourly baseline): the last full hour must exceed `multiplier` x the mean of the `hours` before AND the floor. */
export const BASELINE_FLOORS = { deletes: 500, reads: 500_000, egressBytes: 5 * 1024 ** 3 } as const;
export const BASELINE_MULTIPLIER = 10;
export const BASELINE_HOURS = 168;

/** How much more than the same hour of the previous days a spike must be. */
export const BASELINE_PEAK_FACTOR = 2;

/**
 * W1 project part, W6: the hour is above the floor, more than `BASELINE_MULTIPLIER` x the usual hour (the mean of the
 * `BASELINE_HOURS` before it; 0 without history) AND more than `BASELINE_PEAK_FACTOR` x `sameHourPeak`: the highest value
 * of the same UTC hour or its two neighbours (summer time, late starts) on the previous 7 days. A job that runs every night
 * (our retention job deletes 8000 to 12000 documents at 03:00 UTC) is thus no spike after its first night.
 * Known limits: a wipe at that hour below twice the job is only seen by the per-writer counters, and so is every wipe by archiving: an
 * archive or a removed tenant is an update for Firestore, not a delete.
 */
export function isBaselineSpike(lastHour: number, usualHour: number, floor: number, sameHourPeak: number): boolean {
  return lastHour > floor && lastHour > BASELINE_MULTIPLIER * usualHour && lastHour > BASELINE_PEAK_FACTOR * sameHourPeak;
}

/** Only these rules lock the project automatically (at severity high, outside a deploy window). */
const LOCK_AUTO_RULES: ReadonlySet<string> = new Set<RansomwareRuleId>(['massWipe', 'iamChange', 'canary']);

export function isLockAutoRule(rule: string): boolean {
  return LOCK_AUTO_RULES.has(rule);
}

/** Shannon entropy in bit per character (UTF-16 code unit); 0 for the empty string. */
export function shannonEntropy(s: string): number {
  if (!s) return 0;
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  const n = [...counts.values()].reduce((a, b) => a + b, 0);
  let h = 0;
  for (const c of counts.values()) {
    const p = c / n;
    h -= p * Math.log2(p);
  }
  return h;
}

/**
 * `before`: a readable text field: long enough, not hex-shaped, and either containing whitespace (no entropy limit: dates, IBANs and
 * HTML push ordinary German past 4.9) or of low entropy (an email address, a URL, a long single word). Line-wrapped base64 and
 * space-separated hex pairs are not readable.
 */
const READABLE_MIN_LENGTH = 20;
const READABLE_MAX_ENTROPY_UNSPACED = 4.5;
const WRAPPED_BASE64_MIN_TOKEN = 40;
/** `after`: an encrypted-looking value. Random base64 of 64 characters averages about 5.1 bit/char; hex has 16 symbols, so 4 bit/char at most. */
const ENCRYPTED_MIN_LENGTH = 64;
const BASE64_MIN_ENTROPY = 4.9;
const HEX_MIN_ENTROPY = 3.5;
const BASE64_SHAPE = /^[A-Za-z0-9+/_-]+={0,2}$/;
const HEX_SHAPE = /^(?:[0-9a-fA-F]{2})+$/;

function readable(before: string): boolean {
  if (HEX_SHAPE.test(before.trim())) return false;
  const tokens = before.trim().split(/\s+/);
  if (tokens.length > 1) {
    const wrapped = tokens.slice(0, -1).every((t) => t.length >= WRAPPED_BASE64_MIN_TOKEN && BASE64_SHAPE.test(t));
    const hexPairs = tokens.every((t) => HEX_SHAPE.test(t));
    return !wrapped && !hexPairs;
  }
  return shannonEntropy(before) < READABLE_MAX_ENTROPY_UNSPACED;
}

/** W3 (Firestore): a readable text field (see `readable`) became an encrypted-looking one (no spaces, >= 64 chars, base64/base64url or hex shape). */
export function looksEncrypted(before: string, after: string): boolean {
  if (typeof before !== 'string' || typeof after !== 'string') return false;
  if (before.length < READABLE_MIN_LENGTH || after.length < ENCRYPTED_MIN_LENGTH) return false;
  if (!readable(before)) return false;
  if (/\s/.test(after)) return false;
  const h = shannonEntropy(after);
  if (HEX_SHAPE.test(after)) return h >= HEX_MIN_ENTROPY;
  return BASE64_SHAPE.test(after) && h >= BASE64_MIN_ENTROPY;
}

type Signature = { offset: number; bytes: number[] };

const ascii = (text: string): number[] => [...text].map((c) => c.charCodeAt(0));

/** Every kind of file we know by its first bytes; each kind has alternatives, each alternative several signatures that must all fit. */
const SIGNATURES: Readonly<Record<string, readonly (readonly Signature[])[]>> = {
  jpeg: [[{ offset: 0, bytes: [0xff, 0xd8, 0xff] }]],
  png: [[{ offset: 0, bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] }]],
  gif: [[{ offset: 0, bytes: ascii('GIF87a') }], [{ offset: 0, bytes: ascii('GIF89a') }]],
  webp: [[{ offset: 0, bytes: ascii('RIFF') }, { offset: 8, bytes: ascii('WEBP') }]],
  pdf: [[{ offset: 0, bytes: ascii('%PDF') }]],
  zip: [
    [{ offset: 0, bytes: [0x50, 0x4b, 0x03, 0x04] }],
    [{ offset: 0, bytes: [0x50, 0x4b, 0x05, 0x06] }],
    [{ offset: 0, bytes: [0x50, 0x4b, 0x07, 0x08] }],
  ],
  bmp: [[{ offset: 0, bytes: ascii('BM') }]],
  tiff: [[{ offset: 0, bytes: [0x49, 0x49, 0x2a, 0x00] }], [{ offset: 0, bytes: [0x4d, 0x4d, 0x00, 0x2a] }]],
  /** HEIC, HEIF, AVIF, MP4, MOV: `ftyp` at offset 4 */
  isoMedia: [[{ offset: 4, bytes: ascii('ftyp') }]],
  xml: [[{ offset: 0, bytes: ascii('<?xml') }], [{ offset: 0, bytes: ascii('<svg') }], [{ offset: 0, bytes: ascii('<!DOCTYPE') }]],
};

/** The declared types we judge. */
const CONTENT_TYPE_KIND: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpeg', 'image/jpg': 'jpeg', 'image/pjpeg': 'jpeg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
  'application/pdf': 'pdf', 'application/zip': 'zip', 'application/x-zip-compressed': 'zip', 'application/x-zip': 'zip',
};

/** A signature matches when every byte present in `head` agrees (a head shorter than the signature is not held against it). */
function matches(head: Uint8Array, alternative: readonly Signature[]): boolean {
  return alternative.every(({ offset, bytes }) => bytes.every((b, i) => offset + i >= head.length || head[offset + i] === b));
}

/**
 * W3 (Storage): the first bytes fit none of the known signatures (JPEG, PNG, GIF, WebP, PDF, ZIP, BMP, TIFF, ISO media,
 * XML/SVG text) although the declared type is one we judge (JPEG, PNG, GIF, WebP, PDF, ZIP). A known type under another
 * label is no finding: phones send HEIC and WebP photos as `image/jpeg`. Any other declared type and an empty head
 * never mismatch.
 */
export function magicMismatch(head: Uint8Array, contentType: string): boolean {
  if (!(head instanceof Uint8Array) || head.length === 0 || typeof contentType !== 'string') return false;
  if (!CONTENT_TYPE_KIND[contentType.split(';')[0].trim().toLowerCase()]) return false;
  return !Object.values(SIGNATURES).some((alternatives) => alternatives.some((alt) => matches(head, alt)));
}

const RANSOM_EXTENSIONS = ['.locked', '.encrypted', '.crypt', '.enc'];
const RANSOM_NAMES = [/^README.*DECRYPT/i, /^HOW_TO_RECOVER/i, /RANSOM[ _-]?(NOTE|LETTER|INFO|INSTRUCTIONS?|PAY|PAYMENT)/i];

/** W3 (Storage): a ransomware extension or ransom-note name; the path prefix is ignored, case too. */
export function ransomName(name: string): boolean {
  if (typeof name !== 'string' || !name) return false;
  const base = name.slice(name.lastIndexOf('/') + 1);
  const lower = base.toLowerCase();
  return RANSOM_EXTENSIONS.some((ext) => lower.endsWith(ext)) || RANSOM_NAMES.some((re) => re.test(base));
}
