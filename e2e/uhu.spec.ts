import { test, expect, chromium, type Browser, type Page } from '@playwright/test';

/**
 * UHU — Users help users (spec 1.188 §19 e2e): two tenants, one helper and one requester —
 * search, request, accept, chat link, done, thanks, rate; a rating appears only after the third.
 *
 * ⚠️ LIVE: this suite runs against the live Firebase project (after the functions + rules deploy,
 * plan Task 11) and creates REAL requests, notifications and a rating. It is skipped unless
 * `UHU_E2E=1` is set.
 *
 * AUTH PATTERN: CDP connect to two already-running, already-signed-in Chromes — the same pattern as
 * `feature-toggle.spec.ts` / `calendar.spec.ts`, NOT `storageState` (Firebase Auth lives in
 * IndexedDB, which storageState does not capture). Two Chromes because requester and helper are two
 * different users in two different tenants.
 *
 * SETUP
 *  1. Start two Chromes with separate profiles:
 *       /Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome \
 *         --remote-debugging-port=9222 --user-data-dir=/tmp/chrome-e2e-requester
 *       /Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome \
 *         --remote-debugging-port=9223 --user-data-dir=/tmp/chrome-e2e-helper
 *  2. Serve both apps (two tenants):
 *       pnpm nx serve scs-app --port 4201      # requester (UHU_REQUESTER_URL)
 *       pnpm nx serve bkg-app --port 4202      # helper    (UHU_HELPER_URL), e.g. another tenant
 *     Both tenants need the `uhu` feature block enabled.
 *  3. Sign in by hand: Chrome 9222 as a member of the requester tenant, Chrome 9223 as a member of
 *     the helper tenant. The two must be different persons.
 *  4. In the helper's Chrome create the 1LS profile: /private/uhu → context menu «Mein Helferprofil»
 *     → «Allgemein (alle Vereine)». Use a display name unique among helpers, offer the topic
 *     «Kalender» (topic key `calendar`) and the channel «Chat», accept the rules, not paused.
 *  5. Run (the helper's display name goes in UHU_HELPER_NAME):
 *       UHU_E2E=1 UHU_HELPER_NAME='…' npx playwright test e2e/uhu.spec.ts --project=chromium
 *     Optional env: UHU_REQUESTER_CDP (http://localhost:9222), UHU_REQUESTER_URL (http://localhost:4201),
 *     UHU_HELPER_CDP (http://localhost:9223), UHU_HELPER_URL (http://localhost:4202).
 *
 * The run creates one request titled `E2E UHU <timestamp>`; it is not deleted afterwards.
 * `playwright.config.ts` starts scs-app on 4201 as webServer; `reuseExistingServer` covers an
 * already running one.
 *
 * Selectors come from the templates in libs/social/uhu/{feature,ui}/src/lib. Where a step depends on
 * something the source does not settle, a comment says so.
 */

const REQUESTER_CDP = process.env['UHU_REQUESTER_CDP'] ?? 'http://localhost:9222';
const REQUESTER_URL = process.env['UHU_REQUESTER_URL'] ?? 'http://localhost:4201';
const HELPER_CDP = process.env['UHU_HELPER_CDP'] ?? 'http://localhost:9223';
const HELPER_URL = process.env['UHU_HELPER_URL'] ?? 'http://localhost:4202';
const HELPER_NAME = process.env['UHU_HELPER_NAME'] ?? '';

/** unique per run, so each run finds its own request among older ones */
const TITLE = `E2E UHU ${Date.now()}`;
const DESCRIPTION = 'Automatischer E2E-Test (spec 1.188 §19). Bitte ignorieren.';
const TOPIC_LABEL = 'Kalender';

const TIMEOUT = 15000;
const BOOT_TIMEOUT = 30000; // main.ts awaits an App Check token before bootstrap

const ROUTE_HOME = '/private/uhu';
const ROUTE_HELPERS = '/private/uhu/helpers';
const ROUTE_REQUESTS = '/private/uhu/requests';

// labels from libs/social/uhu/util/src/i18n/de.json
const L = {
  findHelp: 'Hilfe finden',
  myRequests: 'Meine Anfragen',
  sendRequest: 'Anfrage senden',
  asking: 'Ich frage',
  helping: 'Ich helfe',
  requested: 'Angefragt',
  accepted: 'Angenommen',
  accept: 'Annehmen',
  done: 'Erledigt',
  thank: 'Danke sagen',
  rate: 'Bewerten',
  openChat: 'Chat öffnen',
  details: 'Anfrage', // `request.title`: the «uhu.details» entry of the request ActionSheet
  fewRatings: 'noch zu wenige Bewertungen',
  noticeRated: 'Danke für deine Bewertung',
  channelChat: 'Chat',
};

let requesterBrowser: Browser;
let helperBrowser: Browser;
let requester: Page;
let helper: Page;
/** the request's key, read from the url after «Anfrage senden» */
let requestKey = '';

/**
 * Opens OUR OWN tab in the signed-in Chrome (never adopt a tab of the human's Chrome; the Firebase
 * Auth session is per profile, so a fresh tab is still signed in).
 */
async function openTab(cdpUrl: string): Promise<{ browser: Browser; page: Page }> {
  const browser = await chromium.connectOverCDP(cdpUrl);
  const page = await browser.contexts()[0].newPage();
  await page.bringToFront();
  return { browser, page };
}

/** goto resolves on `load`, but Angular bootstraps later: wait for the page's ion-content to render */
async function open(page: Page, baseUrl: string, route: string): Promise<void> {
  await page.goto(`${baseUrl}${route}`);
  await page.locator('ion-content').first().waitFor({ state: 'visible', timeout: BOOT_TIMEOUT });
}

/** The «Ich frage» / «Ich helfe» segment of «Meine Anfragen» */
async function selectSegment(page: Page, label: string): Promise<void> {
  const button = page.locator('ion-segment-button').filter({ hasText: label });
  await button.click();
  await expect(button).toHaveClass(/segment-button-checked/, { timeout: TIMEOUT });
}

/** The row of this run's request in «Meine Anfragen» (the list is real-time; the request appears by itself) */
function requestRow(page: Page) {
  return page.locator('ion-item').filter({ hasText: TITLE });
}

/** Taps the request row and chooses an entry of the ion-action-sheet (the label as the user reads it) */
async function chooseFromActionSheet(page: Page, label: string): Promise<void> {
  await requestRow(page).first().click();
  const sheet = page.locator('ion-action-sheet');
  await sheet.waitFor({ state: 'visible', timeout: TIMEOUT });
  await sheet.locator('button').filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) }).click();
}

/** Clicks the save button of the modal's change-confirmation bar — what the user really clicks */
async function confirmModal(page: Page, label: string): Promise<void> {
  const save = page.locator('ion-modal okr-change-confirmation ion-button[disabled="false"], ion-modal okr-change-confirmation ion-button:not([disabled])')
    .filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) });
  await save.first().click({ timeout: TIMEOUT });
}

test.describe.serial('UHU: request → accept → done → thanks → rating', () => {
  test.skip(process.env['UHU_E2E'] !== '1', 'UHU e2e runs against the live project: set UHU_E2E=1 (see the header of e2e/uhu.spec.ts)');
  test.skip(process.env['UHU_E2E'] === '1' && !HELPER_NAME, 'set UHU_HELPER_NAME to the display name of the helper\'s 1LS profile');

  test.beforeAll(async () => {
    test.setTimeout(60000);
    ({ browser: requesterBrowser, page: requester } = await openTab(REQUESTER_CDP));
    ({ browser: helperBrowser, page: helper } = await openTab(HELPER_CDP));
  });

  test.afterAll(async () => {
    // close only our tabs; the human's Chromes stay up (close() on a CDP connection only disconnects)
    await requester?.close().catch(() => undefined);
    await helper?.close().catch(() => undefined);
    await requesterBrowser?.close().catch(() => undefined);
    await helperBrowser?.close().catch(() => undefined);
  });

  test('requester: «Hilfe finden» lists the helper', async () => {
    await open(requester, REQUESTER_URL, ROUTE_HOME);
    await requester.locator('ion-item').filter({ hasText: L.findHelp }).click();
    await expect(requester).toHaveURL(/\/private\/uhu\/helpers/, { timeout: TIMEOUT });

    // Best effort topic filter: the okr-list-filter renders an ion-select for the topic (popover
    // interface). The select's exact DOM is not confirmed from the uhu source (it lives in
    // @okr/shared-ui); if it is absent or the option is missing, the name lookup below still finds the card.
    const topicSelect = requester.locator('okr-list-filter ion-select').first();
    if (await topicSelect.isVisible({ timeout: 5000 }).catch(() => false)) {
      await topicSelect.click();
      const option = requester.locator('ion-popover, ion-alert').getByText(TOPIC_LABEL, { exact: true }).first();
      if (await option.isVisible({ timeout: 3000 }).catch(() => false)) await option.click();
    }

    // Segment «Allgemein» is the default (1LS); click it to be explicit.
    await requester.locator('ion-segment-button[value="general"]').click();
    const card = requester.locator('okr-uhu-helper-card').filter({ has: requester.locator('.name', { hasText: HELPER_NAME }) });
    await expect(card.first()).toBeVisible({ timeout: TIMEOUT });
    await expect(card.first()).toContainText(TOPIC_LABEL);
  });

  test('requester: sends the request and sees «Angefragt»', async () => {
    const card = requester.locator('okr-uhu-helper-card').filter({ has: requester.locator('.name', { hasText: HELPER_NAME }) });
    await card.first().click(); // opens the helper's profile modal
    const profile = requester.locator('ion-modal');
    await expect(profile).toBeVisible({ timeout: TIMEOUT });
    await profile.locator('ion-button').filter({ hasText: L.sendRequest }).click();

    // the request modal (okr-uhu-request-edit-modal)
    const modal = requester.locator('ion-modal okr-uhu-request-form');
    await expect(modal).toBeVisible({ timeout: TIMEOUT });

    // topic: preselected from the filter or the helper's first topic; select «Kalender» explicitly when the select shows another
    const topicSelect = modal.locator('ion-select[name="topicKey"]');
    if (!(await topicSelect.innerText()).includes(TOPIC_LABEL)) {
      await topicSelect.click();
      await requester.locator('ion-popover').getByText(TOPIC_LABEL, { exact: true }).first().click();
    }

    await modal.locator('ion-input[name="title"] input, ion-input input').first().fill(TITLE);
    await modal.locator('ion-textarea textarea').first().fill(DESCRIPTION);

    // channel: the model default is ['chat'], and the checkbox group offers only the helper's channels
    const chat = modal.locator('ion-checkbox[name="preferredChannels"]').filter({ hasText: L.channelChat });
    if ((await chat.getAttribute('aria-checked')) !== 'true') await chat.click();
    await expect(chat).toHaveAttribute('aria-checked', 'true', { timeout: TIMEOUT });

    // the change-confirmation bar appears once the form is valid and dirty; its save button reads «Anfrage senden»
    await confirmModal(requester, L.sendRequest);

    // the store navigates to /private/uhu/requests/<key> after the callable
    await expect(requester).toHaveURL(/\/private\/uhu\/requests\/[^/?#]+/, { timeout: 30000 });
    requestKey = requester.url().split('/private/uhu/requests/')[1].split(/[?#]/)[0];
    expect(requestKey).not.toBe('');
    await expect(requester.locator('okr-uhu-request-page ion-card').first()).toContainText(TITLE, { timeout: TIMEOUT });
    await expect(requester.locator('okr-uhu-request-page ion-chip').filter({ hasText: L.requested }).first()).toBeVisible({ timeout: TIMEOUT });

    // and the list «Meine Anfragen» → «Ich frage» shows it under the state «Angefragt»
    await open(requester, REQUESTER_URL, ROUTE_REQUESTS);
    await selectSegment(requester, L.asking);
    await expect(requestRow(requester).first()).toBeVisible({ timeout: TIMEOUT });
    await expect(requester.locator('ion-item-divider').filter({ hasText: L.requested }).first()).toBeVisible({ timeout: TIMEOUT });
  });

  test('helper: opens the request under «Ich helfe» and accepts it', async () => {
    await open(helper, HELPER_URL, ROUTE_HOME);
    await helper.locator('ion-item').filter({ hasText: L.myRequests }).click();
    await expect(helper).toHaveURL(/\/private\/uhu\/requests/, { timeout: TIMEOUT });
    await selectSegment(helper, L.helping);
    await expect(requestRow(helper).first()).toBeVisible({ timeout: 30000 });

    // the row's ActionSheet: «Anfrage» (details) is always offered
    await chooseFromActionSheet(helper, L.details);
    await expect(helper).toHaveURL(/\/private\/uhu\/requests\/[^/?#]+/, { timeout: TIMEOUT });
    const page = helper.locator('okr-uhu-request-page');
    await expect(page.locator('ion-card').first()).toContainText(TITLE, { timeout: TIMEOUT });

    // «Annehmen» is a lifecycle button on the detail page for the helper while the request is «Angefragt»
    // (the buttons come from store.actionsFor, resolved async: wait for it)
    await page.locator('ion-button').filter({ hasText: new RegExp(`^\\s*${L.accept}\\s*$`) }).click({ timeout: TIMEOUT });

    await expect(page.locator('ion-chip').filter({ hasText: L.accepted }).first()).toBeVisible({ timeout: 30000 });
    // The DM is created by the acceptUhuRequest function; `matrixRoomId` arrives with the request doc.
    // We assert the button exists and do NOT drive the Matrix chat.
    await expect(page.locator('ion-button').filter({ hasText: L.openChat }).first()).toBeVisible({ timeout: 30000 });
  });

  test('requester: sees «Angenommen» and «Chat öffnen»', async () => {
    await open(requester, REQUESTER_URL, `${ROUTE_REQUESTS}/${requestKey}`);
    const page = requester.locator('okr-uhu-request-page');
    await expect(page.locator('ion-chip').filter({ hasText: L.accepted }).first()).toBeVisible({ timeout: 30000 });
    await expect(page.locator('ion-button').filter({ hasText: L.openChat }).first()).toBeVisible({ timeout: 30000 });
  });

  test('requester: marks «Erledigt», says thanks and rates', async () => {
    await open(requester, REQUESTER_URL, ROUTE_REQUESTS);
    await selectSegment(requester, L.asking);

    // Erledigt (the sheet entry; the state divider «Erledigt» only appears afterwards, so scope to the sheet)
    await chooseFromActionSheet(requester, L.done);
    await expect(requester.locator('ion-item-divider').filter({ hasText: L.done }).first()).toBeVisible({ timeout: 30000 });

    // Danke sagen → thanks modal (note optional, bar visible from the start; its save button reads «Danke sagen»)
    await chooseFromActionSheet(requester, L.thank);
    await expect(requester.locator('ion-modal okr-uhu-thanks-form')).toBeVisible({ timeout: TIMEOUT });
    await requester.locator('ion-modal ion-textarea textarea, ion-modal ion-input input').first().fill('Danke, E2E.').catch(() => undefined);
    await confirmModal(requester, L.thank);
    await expect(requester.locator('ion-modal')).toHaveCount(0, { timeout: TIMEOUT });

    // Bewerten → rating modal: no star preselected; the bar shows only after a star is picked
    await chooseFromActionSheet(requester, L.rate);
    const rating = requester.locator('ion-modal okr-uhu-rating-form');
    await expect(rating).toBeVisible({ timeout: TIMEOUT });
    await expect(requester.locator('ion-modal okr-change-confirmation')).toHaveCount(0);
    await rating.locator('ion-button[aria-label^="5 "]').click(); // aria-label is «<n> Sterne»
    await confirmModal(requester, L.rate);
    await expect(requester.locator('ion-modal')).toHaveCount(0, { timeout: TIMEOUT });

    // the confirmation toast «Danke für deine Bewertung. …». A toast is short-lived: if it was missed,
    // the assertion below fails honestly rather than being skipped.
    await expect(requester.locator('ion-toast')).toContainText(L.noticeRated, { timeout: TIMEOUT });
  });

  test('the rating is NOT yet visible on the helper\'s profile', async () => {
    // Ratings publish only from the third rating on (and through the nightly job), so the helper
    // card still reads «noch zu wenige Bewertungen» and shows no stars.
    // Precondition (not checkable from the UI): this helper had fewer than 2 published ratings before this run.
    await open(requester, REQUESTER_URL, ROUTE_HELPERS);
    const card = requester.locator('okr-uhu-helper-card').filter({ has: requester.locator('.name', { hasText: HELPER_NAME }) }).first();
    await expect(card).toBeVisible({ timeout: TIMEOUT });
    await expect(card).toContainText(L.fewRatings);
    await expect(card.locator('.stars')).toHaveCount(0);
  });

  test.fixme('the rating appears after the third rating', async () => {
    // Needs THREE different requesters rating the same helper plus the nightly `uhuMaintenance`
    // run that publishes the ratings (spec 1.188 §19). One signed-in requester Chrome cannot do
    // that, and the nightly job cannot be triggered from a browser. Manual check once three ratings
    // exist and the job ran: the helper card shows stars with «<average> (3)» instead of
    // «noch zu wenige Bewertungen», and the profile modal lists the ratings.
  });
});
