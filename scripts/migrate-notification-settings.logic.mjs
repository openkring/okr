/**
 * Pure planning and write step of migrate-notification-settings.mjs. No Firebase here, so both are
 * unit-tested in migrate-notification-settings.test.mjs.
 *
 * The mapping is `legacyNotifications` / `notificationChannels` of @okr/shared-util-core written out
 * again (plain JavaScript cannot import them): the stored value must be what the reader returns today.
 */

const ALL = ['post', 'email', 'chat'];
const ELECTRONIC = ['email', 'chat'];
const IN_APP = ['chat'];

/** Copy of NOTIFICATION_CHANNELS in notification-settings.model.ts; a test keeps the two equal. */
export const NOTIFICATION_CHANNELS = {
  invoice: ALL,
  news: ALL,
  invitation: ELECTRONIC,
  event: ELECTRONIC,
  journal: ELECTRONIC,
  chat: ELECTRONIC,
  fileTransfer: ELECTRONIC,
  task: IN_APP,
  call: IN_APP,
  membership: IN_APP,
  trip: IN_APP,
  marketplace: IN_APP,
  uhu: IN_APP,
  address: IN_APP,
};

/** The old numeric `DeliveryType` values by index, as in delivery-channel.util.ts. */
const LEGACY_BY_INDEX = ['post', 'email', 'email', 'email', 'chat'];

/** A write that lost against another one is planned again this often, then the doc counts as failed. */
export const MAX_ATTEMPTS = 3;
/** gRPC status of an update whose `lastUpdateTime` precondition no longer holds. */
const FAILED_PRECONDITION = 9;

/** What the output says about an error. Never its message, which can hold a path or an address. */
export function errorKey(err) {
  const code = err?.code;
  // a system code such as ENOSPC is safe to print, any other string is not
  const isSafe = Number.isInteger(code) || (typeof code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(code));
  return isSafe ? `code ${code}` : (err?.name ?? 'unknown');
}

/** `toDeliveryChannels`: an old field as a non-empty channel list. */
function toDeliveryChannels(raw) {
  if (ALL.includes(raw)) return [raw];
  if (Number.isInteger(raw) && raw >= 0 && raw < LEGACY_BY_INDEX.length) return [LEGACY_BY_INDEX[raw]];
  if (Array.isArray(raw)) {
    const found = ALL.filter((channel) => raw.includes(channel));
    if (found.length > 0) return found;
  }
  return [...ELECTRONIC];
}

function legacyNotifications(doc) {
  const news = toDeliveryChannels(doc.newsDelivery);
  const electronic = news.filter((channel) => channel !== 'post');
  const settings = Object.fromEntries(Object.keys(NOTIFICATION_CHANNELS).map((source) => [source, ['chat']]));
  settings.invoice = toDeliveryChannels(doc.invoiceDelivery);
  settings.news = news;
  for (const source of ['invitation', 'event', 'journal', 'fileTransfer']) settings[source] = [...electronic];
  // chat pushes ignore `newsDelivery` today, so in-app stays on for everyone
  settings.chat = NOTIFICATION_CHANNELS.chat.filter((channel) => channel === 'chat' || electronic.includes(channel));
  return settings;
}

/**
 * What to store on one doc: only the sources without a stored list, so a choice is never touched and a
 * second run plans nothing. An empty list is a choice (off).
 *
 * @param {{notifications?: unknown, newsDelivery?: unknown, invoiceDelivery?: unknown}} doc
 * @returns {Record<string, string[]> | undefined}
 */
export function planNotifications(doc) {
  const stored = doc.notifications;
  const missing = Object.keys(NOTIFICATION_CHANNELS).filter((source) => !Array.isArray(stored?.[source]));
  if (missing.length === 0) return undefined;

  const legacy = legacyNotifications(doc);
  const plan = Object.fromEntries(missing.map((source) => [source, legacy[source]]));
  // the reader's invoice rule: in-app alone only while chat is in-app, else the invoice gives no signal
  const chat = Array.isArray(stored?.chat) ? stored.chat : legacy.chat;
  if (plan.invoice?.length === 1 && plan.invoice[0] === 'chat' && !chat.includes('chat')) plan.invoice = [...ELECTRONIC];
  return plan;
}

/**
 * The arguments of `DocumentReference.update`: field, value, …, precondition. One path per source, so a
 * switch changed meanwhile survives.
 */
export function updateArgs(plan, lastUpdateTime, fieldPath) {
  return [...Object.entries(plan).flatMap(([source, channels]) => [fieldPath(source), channels]), { lastUpdateTime }];
}

/**
 * Writes one doc from the state it was planned from. An old app may change `newsDelivery` between the
 * read and the write, and a stale plan would copy the old value back over it (onUserNotificationsWritten
 * takes a stored source for a new choice). So the write fails when the doc moved on, and the doc is read,
 * planned and backed up again.
 *
 * @param snapshot the doc as read
 * @param {{backup: (data: object) => void, write: (ref, plan: object, lastUpdateTime) => Promise<unknown>}} store
 * @returns the written plan and the data it was planned from; undefined = nothing to write
 */
export async function migrateDoc(snapshot, { backup, write }) {
  let current = snapshot;
  for (let attempt = 1; current.exists; attempt++) {
    const data = current.data();
    const plan = planNotifications(data);
    if (!plan) return undefined;
    backup(data);
    try {
      await write(current.ref, plan, current.updateTime);
      return { plan, data };
    } catch (err) {
      if (err?.code !== FAILED_PRECONDITION || attempt >= MAX_ATTEMPTS) throw err;
      current = await current.ref.get();
    }
  }
  return undefined;
}
