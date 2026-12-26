/** What the page «Gästezugriffe» derives from the server's answer: buttons, badges, texts and circle sizes. */
import { GuestAccessHint, GuestAccessRow, GuestAccessState } from './journal-guest-access.util';
import { JOURNAL_I18N_KEYS } from './journal-i18n';

export type GuestAccessAction = 'block' | 'letIn' | 'newLink';
export type GuestAccessBadge = 'hint' | 'blocked' | 'expired';

const MIN_RADIUS = 6;
const MAX_RADIUS = 22;
/** From this many visits on, the busiest place gets the largest circle; below, a single visit stays the smallest one. */
const FULL_SIZE_VISITS = (MAX_RADIUS / MIN_RADIUS) ** 2;

/** Phones change their IPv6 address often: a guest can have dozens. */
const SHOWN_ADDRESSES = 10;

/** Everyday names of the systems that belong to one maker's devices. */
const DEVICE_OF_OS: Record<string, string> = { iOS: 'iPhone', iPadOS: 'iPad', macOS: 'Mac' };

/** Pixels: the area grows with the visits, relative to the `busiest` place. */
export function accessCircleRadius(visits: number, busiest: number): number {
  const radius = MAX_RADIUS * Math.sqrt(visits / Math.max(busiest, FULL_SIZE_VISITS));
  return Math.min(MAX_RADIUS, Math.max(MIN_RADIUS, radius));
}

/** The first ten lines of a guest's addresses, which come newest first, and how many more there are. */
export function newestAddresses<T>(addresses: T[]): { shown: T[]; more: number } {
  return { shown: addresses.slice(0, SHOWN_ADDRESSES), more: Math.max(0, addresses.length - SHOWN_ADDRESSES) };
}

/** The buttons of a guest, by the state of their link. */
export function accessActions(state: GuestAccessState): GuestAccessAction[] {
  switch (state) {
    case 'live': return ['block', 'newLink'];
    case 'blocked': return ['letIn', 'newLink'];
    case 'expired': return ['newLink'];
    case 'none': return [];
  }
}

/** The hint first, as it asks for attention; a blocked or expired link stays visible beside it. */
export function accessBadges(row: Pick<GuestAccessRow, 'state' | 'hint'>): GuestAccessBadge[] {
  const badges: GuestAccessBadge[] = row.hint ? ['hint'] : [];
  if (row.state === 'blocked' || row.state === 'expired') badges.push(row.state);
  return badges;
}

/** The sentence that gives the reason; without several known countries it speaks of far places. */
export function accessHintKey(hint: GuestAccessHint): keyof typeof JOURNAL_I18N_KEYS {
  if (hint.reason === 'sameTime') return 'access_hint_same_time';
  return hint.countries > 1 ? 'access_hint_spread' : 'access_hint_spread_one';
}

/** The word for a count, by the plural rule of the language: French takes the singular for 0 as well. */
export function accessWord(count: number, one: string, many: string, lang: string): string {
  return new Intl.PluralRules(lang).select(count) === 'one' ? one : many;
}

/** «1 Zugriff», «3 Zugriffe». */
export function accessCount(count: number, one: string, many: string, lang: string): string {
  return `${count} ${accessWord(count, one, many, lang)}`;
}

/** «26.12.2026, 14:05» in the language and in local time; '' without a valid date. */
export function accessDate(iso: string, lang: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  // plain English would put the month first
  return new Intl.DateTimeFormat(lang === 'en' ? 'en-GB' : lang, {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(date);
}

/** The country of a two-letter code; anything that is no code stays as it is. */
export function countryName(code: string, lang: string): string {
  try {
    return new Intl.DisplayNames([lang], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** «Stäfa, Schweiz», the country alone without a city, '' when neither is known. */
export function accessPlace(city: string, country: string, lang: string): string {
  return [city, country ? countryName(country, lang) : ''].filter((part) => part).join(', ');
}

/** «iPhone · Safari»; `unknown` stands for a part that was not recognised, and once for both. */
export function accessDevice(os: string, browser: string, unknown: string): string {
  const system = !os || os === 'other' ? unknown : DEVICE_OF_OS[os] ?? os;
  const program = !browser || browser === 'other' ? unknown : browser;
  return system === program ? system : `${system} · ${program}`;
}
