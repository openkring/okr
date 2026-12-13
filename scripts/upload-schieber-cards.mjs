#!/usr/bin/env node
// Upload the Schieber card faces into the default Storage bucket, where imgix serves them:
//   gs://bkaiser-org.appspot.com/games/schieber/<deck>/<suit>-<rank>.webp
//   → <imgixBaseUrl>/games/schieber/<deck>/<suit>-<rank>.webp   (cardImagePath in @okr/games-schieber-util)
// The pictures are a commercial deck's artwork, so they stay out of git (the core is public): the
// source folder lives outside the repo. Until a face is uploaded the app draws its own SVG card instead.
//
// <dir> must hold de/ and fr/, each with the 36 files <suit>-<rank>.webp
// (suit: schellen | rosen | schilten | eicheln, rank: 6–14; the French suits use the German ids:
// Herz = rosen, Ecken = schellen, Schaufel = schilten, Kreuz = eicheln).
//
// Usage (needs application default credentials with write access to the bucket):
//   node scripts/upload-schieber-cards.mjs <dir>            # skips faces already uploaded
//   node scripts/upload-schieber-cards.mjs <dir> --force    # re-upload all

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getStorage } from 'firebase-admin/storage';

const BUCKET = 'bkaiser-org.appspot.com';
const DECKS = ['de', 'fr'];
const SUITS = ['schellen', 'rosen', 'schilten', 'eicheln'];
const RANKS = [6, 7, 8, 9, 10, 11, 12, 13, 14];

const args = process.argv.slice(2);
const force = args.includes('--force');
const dir = args.find(a => !a.startsWith('--'));
if (!dir) {
  console.error('usage: node scripts/upload-schieber-cards.mjs <dir> [--force]');
  process.exit(1);
}

// check the whole set first: a half-uploaded deck would mix pictures and SVG faces
const files = DECKS.flatMap(deck => SUITS.flatMap(suit => RANKS.map(rank => `${deck}/${suit}-${rank}.webp`)));
const missing = files.filter(f => !existsSync(join(dir, f)));
if (missing.length) {
  console.error(`missing ${missing.length} of ${files.length} files, e.g. ${missing.slice(0, 3).join(', ')}`);
  process.exit(1);
}

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org', storageBucket: BUCKET });
const bucket = getStorage().bucket();

let uploaded = 0;
let skipped = 0;
for (const f of files) {
  const file = bucket.file(`games/schieber/${f}`);
  if (!force && (await file.exists())[0]) {
    skipped++;
    continue;
  }
  const data = readFileSync(join(dir, f));
  // RIFF....WEBP: never upload something else under a card's name
  if (data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WEBP') {
    console.error(`${f} is not a webp image`);
    process.exit(1);
  }
  await file.save(data, {
    contentType: 'image/webp',
    metadata: { cacheControl: 'public, max-age=31536000' },
    resumable: false,
  });
  uploaded++;
}
console.log(`${uploaded} uploaded, ${skipped} already there`);
