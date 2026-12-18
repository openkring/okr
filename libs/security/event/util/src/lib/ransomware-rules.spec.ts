import { describe, expect, it } from 'vitest';
import {
  BASELINE_FLOORS, INFRA_RULE_SCORES, RANSOMWARE_RULE_SCORES, WIPE_THRESHOLDS, isLockAutoRule, looksEncrypted, magicMismatch, ransomName,
  shannonEntropy,
} from './ransomware-rules';

const bytes = (...b: number[]) => Uint8Array.from(b);
const ascii = (s: string) => Uint8Array.from([...s].map((c) => c.charCodeAt(0)));

/** deterministic pseudo-random base64 text */
function randomBase64(n: number): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let x = 12345;
  let out = '';
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) % 2147483648;
    out += alphabet[(x >> 8) % 64];
  }
  return out;
}

describe('constants', () => {
  it('scores follow spec §5', () => {
    expect(RANSOMWARE_RULE_SCORES).toEqual({ massWipe: 90, massOverwrite: 70, encryptedContent: 90, recoveryTampering: 100, iamChange: 90, exfiltration: 80, canary: 100 });
    expect(INFRA_RULE_SCORES).toEqual({ rulesRelease: 60, functionDeploy: 60, secretChange: 70 });
    expect(WIPE_THRESHOLDS).toEqual({ deletes: 50, overwrites: 100, encrypted: 5, storage: 100, windowMin: 10 });
    expect(BASELINE_FLOORS).toEqual({ deletes: 500, reads: 500000, egressBytes: 5 * 1024 ** 3 });
  });

  it('locks automatically on W1, W5 and W9 only', () => {
    for (const r of ['massWipe', 'iamChange', 'canary']) expect(isLockAutoRule(r), r).toBe(true);
    for (const r of ['massOverwrite', 'encryptedContent', 'recoveryTampering', 'exfiltration', 'rulesRelease', 'massDelete', '']) expect(isLockAutoRule(r), r).toBe(false);
  });
});

describe('shannonEntropy', () => {
  it('is 0 for empty and single-symbol text and 1 for a fair coin', () => {
    expect(shannonEntropy('')).toBe(0);
    expect(shannonEntropy('aaaa')).toBe(0);
    expect(shannonEntropy('abab')).toBeCloseTo(1, 10);
  });
});

describe('looksEncrypted', () => {
  const prose = 'Die Generalversammlung findet am Samstag im Clubhaus statt, anschliessend gibt es einen Apéro für alle Mitglieder.';

  it('does not flag normal content', () => {
    expect(shannonEntropy(prose)).toBeLessThan(4.5);
    const normal = [
      prose,
      'https://example.org/dokumente/protokoll/2026/generalversammlung.pdf',
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'k3Jd9sLq2VxT7mWpZ0aHcYbN8uRfE5oGtQ1iXeA4Dw',
      '@mitglied:matrix.example.org',
      '!AbCdEfGhIjKlMnOpQr:matrix.example.org',
      prose.replace(/ /g, '_'),
    ];
    for (const after of normal) expect(looksEncrypted(prose, after), after.slice(0, 30)).toBe(false);
  });

  it('does not flag a token that was already random, or a short text', () => {
    const token = randomBase64(43);
    expect(looksEncrypted(token, randomBase64(128))).toBe(false);
    expect(looksEncrypted('kurz', randomBase64(64))).toBe(false);
    expect(looksEncrypted(prose, 'kurz')).toBe(false);
  });

  it('flags prose that became random base64 or hex', () => {
    expect(looksEncrypted(prose, randomBase64(200))).toBe(true);
    expect(looksEncrypted(prose, randomBase64(400))).toBe(true);
    const hex = Buffer.from(randomBase64(120), 'base64').toString('hex');
    expect(looksEncrypted(prose, hex)).toBe(true);
  });

  it('needs about 130 characters: random base64 of 64 characters stays below the 5.5 bit/char of spec §5 W3', () => {
    expect(shannonEntropy(randomBase64(64))).toBeLessThan(5.5);
    expect(looksEncrypted(prose, randomBase64(64))).toBe(false);
  });

  it('does not flag when the new text still has spaces', () => {
    expect(looksEncrypted(prose, randomBase64(40) + ' ' + randomBase64(40))).toBe(false);
  });

  it('never throws on non-strings', () => {
    expect(looksEncrypted(undefined as unknown as string, null as unknown as string)).toBe(false);
  });
});

describe('magicMismatch', () => {
  const jpeg = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0x10);
  const png = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0);
  const gif = ascii('GIF89a\u0001\u0000');
  const webp = ascii('RIFF\u0000\u0000\u0000\u0000WEBPVP8 ');
  const pdf = ascii('%PDF-1.7\n');
  const zip = bytes(0x50, 0x4b, 0x03, 0x04, 0x14, 0);
  const junk = ascii('Q3JhenkgZW5jcnlwdGVkIGJ5dGVz');

  it.each([
    ['image/jpeg', jpeg], ['image/png', png], ['image/gif', gif], ['image/webp', webp], ['application/pdf', pdf], ['application/zip', zip],
    ['IMAGE/JPEG; charset=binary', jpeg], ['image/jpg', jpeg],
  ])('accepts %s with its own signature', (type, head) => {
    expect(magicMismatch(head, type)).toBe(false);
  });

  it.each(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf', 'application/zip'])('flags %s with foreign bytes', (type) => {
    expect(magicMismatch(junk, type)).toBe(true);
  });

  it('flags a PNG declared as JPEG and a WebP without its WEBP tag', () => {
    expect(magicMismatch(png, 'image/jpeg')).toBe(true);
    expect(magicMismatch(ascii('RIFF\u0000\u0000\u0000\u0000WAVEfmt '), 'image/webp')).toBe(true);
  });

  it('judges neither unknown types nor an empty head', () => {
    expect(magicMismatch(junk, 'text/plain')).toBe(false);
    expect(magicMismatch(junk, 'application/octet-stream')).toBe(false);
    expect(magicMismatch(new Uint8Array(0), 'image/jpeg')).toBe(false);
  });
});

describe('ransomName', () => {
  it.each(['photo.locked', 'a/b/report.pdf.ENCRYPTED', 'x.crypt', 'y.enc', 'docs/README_TO_DECRYPT.txt', 'readme-decrypt.html', 'HOW_TO_RECOVER_FILES.txt', 'pay_RANSOM_note.txt'])(
    'flags %s', (name) => expect(ransomName(name)).toBe(true));

  it.each(['photo.JPG', 'bericht.pdf', 'README.md', 'encoding.txt', 'folder.enc/readme.txt', 'recover-plan.pdf', 'sync.encode', ''])(
    'accepts %s', (name) => expect(ransomName(name)).toBe(false));
});
