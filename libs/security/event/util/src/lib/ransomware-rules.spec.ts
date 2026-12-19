import { describe, expect, it } from 'vitest';
import {
  BASELINE_FLOORS, BASELINE_HOURS, BASELINE_MULTIPLIER, INFRA_RULE_SCORES, RANSOMWARE_RULE_SCORES, WIPE_DAY_DELETES, WIPE_THRESHOLDS, isBaselineSpike, isLockAutoRule, looksEncrypted, magicMismatch, ransomName,
  shannonEntropy,
} from './ransomware-rules';

const bytes = (...b: number[]) => Uint8Array.from(b);
const ascii = (s: string) => Uint8Array.from([...s].map((c) => c.charCodeAt(0)));

describe('constants', () => {
  it('scores follow spec §5', () => {
    expect(RANSOMWARE_RULE_SCORES).toEqual({ massWipe: 90, massOverwrite: 70, encryptedContent: 90, recoveryTampering: 100, iamChange: 90, exfiltration: 80, canary: 100 });
    expect(INFRA_RULE_SCORES).toEqual({ rulesRelease: 60, functionDeploy: 60, secretChange: 70, appCheckChange: 70 });
    expect(WIPE_DAY_DELETES).toBe(300);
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
  /** fixed random samples, generated once */
  const RANDOM_64 = [
    'aL+xXhpbEO2Q3uf0fnPhR7tHNPvWONnN6RUtR8iEc1KYWqjtrC4wlQoyiQKYyjmH',
    'Xo9mDhxnjA+gBXcUKO9gl1pW3oq/JYdlMA4VsWAuRRszpZHAHNBJaJwvCYdNCmIJ',
    'Hy2N3NrPGJn/8FHBRTCLEOvSf4exnBn945M8ZDqP0I0C18TP0fdfdx/GOWW+/4Ro',
    'iKHOi9fWnc2SlgZd93uYY9nYoLZgZ6dtGZ2He8rzzzZAUygH91eLISfC2shfogco',
  ];
  const RANDOM_URL64 = 'RIDXtprIvXJonW0CQyOq-T7ChRR5_6kD0v8W1dA0SiFEVPAeE4GEJYlFRkA6zuWQ';
  const RANDOM_HEX = '9f2c41ab7e03d85a16bc4470e9d1a3f58c2b7e60d4915af3b8c7026e1d5f9a43';

  it('flags prose that became 64 random base64, base64url or hex characters', () => {
    for (const after of RANDOM_64) {
      expect(after).toHaveLength(64);
      expect(looksEncrypted(prose, after), after).toBe(true);
    }
    expect(looksEncrypted(prose, RANDOM_URL64)).toBe(true);
    expect(looksEncrypted(prose, RANDOM_HEX)).toBe(true);
  });

  it('does not flag normal content', () => {
    const normal = [
      prose,
      prose.repeat(3),
      'k3Jd9sLq2VxT7mWpZ0aHcYbN8uRfE5oGtQ1iXeA4Dw', // 43-char feed token
      'https://example.org/dokumente/protokoll/2026/generalversammlung-mit-allen-mitgliedern.pdf',
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      '@mitglied:matrix.example.org',
      '!AbCdEfGhIjKlMnOpQr:matrix.example.org',
      'Donaudampfschifffahrtsgesellschaftskapitaenspatentinhabervereinsmitgliederversammlung',
    ];
    for (const after of normal) expect(looksEncrypted(prose, after), after.slice(0, 30)).toBe(false);
  });

  it('treats ordinary German with dates, phone numbers, an IBAN or HTML as readable before-text', () => {
    const invitation = 'Einladung zur Sitzung am 14.03.2027 um 19:30 Uhr, Rückfragen bitte an 044 123 45 67 oder 079 987 65 43.';
    const invoiceLine = 'Mitgliederbeitrag 2027, bitte zahlen auf CH93 0076 2011 6238 5295 7 (Ref. RF18 5390 0754 7034).';
    const html = '<p>Liebe Mitglieder, <b>am 3. Mai</b> findet die <a href="https://example.org/ag">Versammlung</a> statt.</p>';
    for (const before of [invitation, invoiceLine, html]) {
      for (const after of [RANDOM_64[0], RANDOM_64[2], RANDOM_URL64]) expect(looksEncrypted(before, after), before.slice(0, 20)).toBe(true);
    }
  });

  it('reads unspaced text as readable only when its entropy is low, and never a hex or base64 value', () => {
    expect(looksEncrypted('Donaudampfschifffahrtsgesellschaft', RANDOM_64[0])).toBe(true);
    expect(looksEncrypted('mitglied.vorname.nachname@verein-example.org', RANDOM_64[0])).toBe(true);
    expect(looksEncrypted(RANDOM_HEX, RANDOM_64[0])).toBe(false);
    expect(looksEncrypted(RANDOM_64[1], RANDOM_64[0])).toBe(false); // base64-shaped and high entropy
  });

  it('tests the hex shape on the trimmed before-text', () => {
    expect(looksEncrypted(RANDOM_HEX + '\n', RANDOM_64[0])).toBe(false);
    expect(looksEncrypted('  ' + RANDOM_HEX + ' \r\n', RANDOM_64[0])).toBe(false);
  });

  it('does not treat line-wrapped base64 or space-separated hex pairs as readable', () => {
    const wrapped = (RANDOM_64[0].repeat(2).match(/.{1,48}/g) ?? []).join('\n');
    expect(looksEncrypted(wrapped, RANDOM_64[2])).toBe(false);
    expect(looksEncrypted(RANDOM_64[0] + ' ' + RANDOM_64[1] + ' ' + RANDOM_64[2].slice(0, 30), RANDOM_64[3])).toBe(false);
    const hexPairs = (RANDOM_HEX.match(/../g) ?? []).join(' ');
    expect(looksEncrypted(hexPairs, RANDOM_64[0])).toBe(false);
    expect(looksEncrypted('Liebe Mitglieder, ' + 'x'.repeat(5) + ' Einladung folgt', RANDOM_64[0])).toBe(true);
  });

  it('does not flag a value that was already random, or a short text', () => {
    expect(looksEncrypted(RANDOM_64[0], RANDOM_64[1])).toBe(false);
    expect(looksEncrypted('kurz', RANDOM_64[0])).toBe(false);
    expect(looksEncrypted(prose, 'kurz')).toBe(false);
    expect(looksEncrypted(prose, RANDOM_64[0].slice(0, 63))).toBe(false);
  });

  it('does not flag when the new text still has spaces', () => {
    expect(looksEncrypted(prose, RANDOM_64[0] + ' ' + RANDOM_64[1])).toBe(false);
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

  it('a known type under another label is no finding: phones send HEIC, WebP and PNG as image/jpeg', () => {
    const heic = bytes(0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0, 0, 0);
    expect(magicMismatch(heic, 'image/jpeg')).toBe(false);
    expect(magicMismatch(webp, 'image/jpeg')).toBe(false);
    expect(magicMismatch(png, 'image/jpeg')).toBe(false);
    expect(magicMismatch(ascii('BM\u0000\u0000\u0000\u0000\u0000\u0000'), 'image/png')).toBe(false);
    expect(magicMismatch(bytes(0x49, 0x49, 0x2a, 0, 8, 0, 0, 0), 'image/jpeg')).toBe(false);
    expect(magicMismatch(bytes(0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8), 'image/jpeg')).toBe(false);
    expect(magicMismatch(ascii('<svg xmlns="http'), 'image/png')).toBe(false);
    expect(magicMismatch(ascii('<?xml version="1.'), 'image/png')).toBe(false);
    expect(magicMismatch(pdf, 'image/jpeg')).toBe(false);
  });

  it('a head that fits none of the known signatures is a finding, whatever the label', () => {
    const random = bytes(0x9c, 0x1f, 0xe3, 0x55, 0x07, 0xa1, 0xbb, 0x42, 0x10, 0x99, 0xc3, 0x6e, 0x2d, 0x84, 0x71, 0xf0);
    expect(magicMismatch(random, 'image/jpeg')).toBe(true);
    expect(magicMismatch(random, 'application/pdf')).toBe(true);
    expect(magicMismatch(ascii('RIFF\u0000\u0000\u0000\u0000WAVEfmt '), 'image/webp')).toBe(true);
  });

  it('judges neither unknown types nor an empty head', () => {
    expect(magicMismatch(junk, 'text/plain')).toBe(false);
    expect(magicMismatch(junk, 'application/octet-stream')).toBe(false);
    expect(magicMismatch(new Uint8Array(0), 'image/jpeg')).toBe(false);
  });
});

describe('ransomName', () => {
  it.each(['photo.locked', 'a/b/report.pdf.ENCRYPTED', 'x.crypt', 'y.enc', 'docs/README_TO_DECRYPT.txt', 'readme-decrypt.html', 'HOW_TO_RECOVER_FILES.txt', 'pay_RANSOM_note.txt', 'RANSOM_NOTE.txt', 'ransom-letter.html', 'Ransom Payment.txt', 'ransominfo.txt'])(
    'flags %s', (name) => expect(ransomName(name)).toBe(true));

  it.each(['photo.JPG', 'Ransomware-Schulung.pdf', 'Anleitung.pdf', 'readme.txt', 'bericht.pdf', 'README.md', 'encoding.txt', 'folder.enc/readme.txt', 'recover-plan.pdf', 'sync.encode', ''])(
    'accepts %s', (name) => expect(ransomName(name)).toBe(false));
});

describe('isBaselineSpike', () => {
  const floor = BASELINE_FLOORS.deletes;
  it('needs more than 10x the usual hour and more than the floor', () => {
    expect(BASELINE_MULTIPLIER).toBe(10);
    expect(BASELINE_HOURS).toBe(168);
    expect(isBaselineSpike(6000, 100, floor, 0)).toBe(true);
    expect(isBaselineSpike(1001, 100, floor, 0)).toBe(true);
    expect(isBaselineSpike(1000, 100, floor, 0)).toBe(false); // exactly 10x
    expect(isBaselineSpike(450, 1, floor, 0)).toBe(false); // 10x but below the floor
    expect(isBaselineSpike(500, 1, floor, 0)).toBe(false); // the floor itself is not above it
    expect(isBaselineSpike(501, 1, floor, 0)).toBe(true);
  });
  it('with no usual level only the floor decides', () => {
    expect(isBaselineSpike(501, 0, floor, 0)).toBe(true);
    expect(isBaselineSpike(500, 0, floor, 0)).toBe(false);
  });
  it('a nightly job is a spike on its first night only (hourly deletes at 03:00 UTC, 2026-12-15 to 17)', () => {
    expect(isBaselineSpike(12037, 15, floor, 0)).toBe(true); // first night: nothing before it
    expect(isBaselineSpike(10007, 437, floor, 12037)).toBe(false);
    expect(isBaselineSpike(8305, 496, floor, 12037)).toBe(false);
    expect(isBaselineSpike(24074, 496, floor, 12037)).toBe(false); // exactly 2x
    expect(isBaselineSpike(30000, 496, floor, 12037)).toBe(true); // a real wipe at that hour
    expect(isBaselineSpike(58854, 496, floor, 400)).toBe(true); // at noon
  });
});
