#!/usr/bin/env node
/**
 * Store screenshots for Google Play and the App Store (spec 1.10 Phase 3b).
 *
 *   STORE_LOGIN=<login> STORE_PASSWORD=<password> node scripts/store-screenshots.mjs scs-app [baseUrl]
 *
 * Kring portal (iOS only; serve with `pnpm nx serve kring-app --configuration runtime --port 4299`):
 *
 *   STORE_LOGIN=… STORE_PASSWORD=… STORE_ROOM='!…' node scripts/store-screenshots.mjs kring-app
 *
 * Logs in as the store-review user against a running build of the app (default
 * http://localhost:4299 — `pnpm nx serve <app> --port 4299`; the dev build passes App Check with the
 * debug token from the app's .env and renders the same UI as the store build) and renders each
 * screen at the exact store pixel sizes:
 *
 *   iPhone 6.9″  440×956 @3 = 1320×2868   → store/ios/screenshots/de-DE/   and Play phoneScreenshots
 *   iPad 13″    1032×1376 @2 = 2064×2752  → store/ios/screenshots/de-DE/   and Play tenInchScreenshots
 *
 * Credentials come ONLY from the environment — the review password is never persisted (skill
 * `authentication`). Output lands in the app's private submodule (`apps/<app>/store/`), in the
 * layouts fastlane `deliver` and `supply` read.
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [app, baseUrl = 'http://localhost:4299'] = process.argv.slice(2);
const login = process.env.STORE_LOGIN;
const password = process.env.STORE_PASSWORD;
if (!app || !login || !password) {
  console.error('usage: STORE_LOGIN=… STORE_PASSWORD=… node scripts/store-screenshots.mjs <app> [baseUrl]');
  process.exit(1);
}

/** The screens per app, in store order. Keep them reachable for an ordinary member (the review user). */
// `waitFor`: text that proves the screen has loaded (the start page shows a splash first).
// `scrollTo`: text to scroll into view before the shot (e.g. one article on a long news page).
const SCS_SCREENS = [
  { name: 'dashboard', url: '/private/dashboard/c-contentpage', waitFor: 'Nächste Anlässe' },
  { name: 'kalender', url: '/calevent/my/c-calevents' },
  // a staged conversation between fake members (Galilei, Einstein) in a group the review user belongs to
  { name: 'chat', url: `/private/chat/contextMenuChat?selectedRoom=${encodeURIComponent('!Kz7VJ2vIvC6WLZfgXRigBfBWWi7RIvMbYtA9AN5disA')}`, waitFor: 'Physiker-Gig' },
  { name: 'news', url: '/private/news_scs/c-contentpage', scrollTo: 'Schweizer Doppelvierer schreibt Geschichte' },
  { name: 'album', url: '/album/scs-album/c-album?folder=scs_20260105scsNeujahrsfahrt' },
  { name: 'kontakt', url: '/private/scs_contact/c-contentpage' },
];

// The Kring portal (spec 1.179), from the invented data of tenant okr. `beforeLogin` is taken on the
// app chooser. The staged chat room is given as STORE_ROOM (its Matrix room id).
const room = process.env.STORE_ROOM;
const KRING_SCREENS = [
  { name: 'auswahl', url: '/portal', waitFor: 'openkring', beforeLogin: true },
  { name: 'dashboard', url: '/private/dashboard/c-contentpage' },
  { name: 'chat', url: `/private/chat/contextMenuChat${room ? `?selectedRoom=${encodeURIComponent(room)}` : ''}` },
  { name: 'kalender', url: '/calevent/my/c-calevents' },
  { name: 'album', url: '/album/okr-album/c-album' },
  { name: 'aufgaben', url: '/task/my/c-tasks' },
];

const IPAD = { id: 'ipad', viewport: { width: 1032, height: 1376 }, scale: 2, isMobile: true, play: 'tenInchScreenshots' };

const APPS = {
  'scs-app': {
    screens: SCS_SCREENS,
    devices: [{ id: 'iphone', viewport: { width: 440, height: 956 }, scale: 3, isMobile: true, play: 'phoneScreenshots' }, IPAD],
    android: true,
  },
  // iOS only: the portal is not the Android app of the same id. 402×874 @3 = 1206×2622, the medium iPhone.
  'kring-app': {
    screens: KRING_SCREENS,
    devices: [{ id: 'iphone', viewport: { width: 402, height: 874 }, scale: 3, isMobile: true }, IPAD],
    tenant: process.env.STORE_TENANT ?? 'okr',
    android: false,
  },
};

const config = APPS[app];
if (!config) {
  console.error(`no screen list for ${app} (known: ${Object.keys(APPS).join(', ')})`);
  process.exit(1);
}

const store = path.join(ROOT, 'apps', app, 'store');
const iosDir = path.join(store, 'ios', 'screenshots', 'de-DE');
fs.mkdirSync(iosDir, { recursive: true });

const browser = await chromium.launch();
try {
  for (const device of config.devices) {
    const context = await browser.newContext({
      viewport: device.viewport, deviceScaleFactor: device.scale, isMobile: device.isMobile,
      hasTouch: true, locale: 'de-CH',
    });
    const page = await context.newPage();
    const playDir = config.android ? path.join(store, 'android', 'de-DE', 'images', device.play) : undefined;
    if (playDir) fs.mkdirSync(playDir, { recursive: true });

    const shoot = async (screen) => {
      if (screen.url) await page.goto(`${baseUrl}${screen.url}`);
      await page.waitForLoadState('networkidle').catch(() => {});
      if (screen.waitFor) await page.getByText(screen.waitFor).first().waitFor({ timeout: 30000 });
      await page.waitForTimeout(5000); // lists, avatars, map tiles
      if (screen.scrollTo) {
        await page.getByText(screen.scrollTo).first().scrollIntoViewIfNeeded({ timeout: 15000 });
        await page.evaluate(() => new Promise((r) => setTimeout(r, 2500))); // images below the fold
      }
      const file = `${String(config.screens.indexOf(screen) + 1).padStart(2, '0')}_${screen.name}`;
      const buf = await page.screenshot({ type: 'png' });
      fs.writeFileSync(path.join(iosDir, `${file}_${device.id}.png`), buf);
      if (playDir) fs.writeFileSync(path.join(playDir, `${file}.png`), buf);
      console.log(`${device.id.padEnd(6)} ${file}  ${device.viewport.width * device.scale}×${device.viewport.height * device.scale}`);
    };

    const dismissCookies = () => page.getByText('Nur notwendige', { exact: true }).click({ timeout: 15000 }).catch(() => {});
    const early = config.screens.filter((s) => s.beforeLogin);
    if (early.length) {
      await page.goto(`${baseUrl}${early[0].url}`);
      await dismissCookies();
      for (const screen of early) await shoot(screen);
    }
    if (config.tenant) {
      // the tenant link stores the choice and reloads the app as that tenant
      await page.goto(`${baseUrl}/t/${config.tenant}`);
      await page.waitForURL((u) => !u.pathname.startsWith('/t/'), { timeout: 60000 });
    }
    await page.goto(`${baseUrl}/auth/login`);
    await dismissCookies();
    await page.locator('input[name="loginEmail"]').fill(login);
    await page.locator('input[name="loginPassword"]').fill(password);
    await page.getByText('Anmelden', { exact: true }).last().click();
    await page.waitForURL((u) => !u.pathname.startsWith('/auth/'), { timeout: 60000 });
    // the portal asks a new person for the terms of use once
    if (config.tenant) await page.getByText('Akzeptieren').click({ timeout: 10000 }).catch(() => {});

    for (const screen of config.screens.filter((s) => !s.beforeLogin)) await shoot(screen);
    await context.close();
  }
} finally {
  await browser.close();
}
