/** Adding, refusing and labelling in «Reisetagebuch ändern»: the footer and the pages for guests. Pure. */
import { GUEST_PAGES_MAX, guestPageKey, guestPagePath } from './journal-guest-link.util';

/** A footer a journal can choose: its template key and its name. */
export interface FooterChoice {
  key: string;
  name: string;
}

/** Why an entry of the page list was not added; '' = nothing was refused. */
export type GuestPageProblem = '' | 'invalid' | 'max';

/**
 * The page list after the list control changed it (`emitted`): an entry that was there stays, a new one is stored as
 * the path of its page. Refused are an address that is no page of this app and a page beyond the limit; a page that
 * is listed already is left out. Always a new array, so the control drops a refused entry.
 */
export function editGuestPages(current: string[], emitted: string[], appOrigins: string[]): { paths: string[]; problem: GuestPageProblem } {
  const known = new Set(current);
  const keys = new Set(current.map(guestPageKey));
  let room = GUEST_PAGES_MAX - emitted.filter((entry) => known.has(entry)).length;
  const paths: string[] = [];
  let problem: GuestPageProblem = '';
  for (const entry of emitted) {
    if (known.has(entry)) {
      paths.push(entry);
      continue;
    }
    const path = guestPagePath(entry, appOrigins);
    const key = path?.split('/')[2];
    if (!path || !key) problem = 'invalid';
    else if (keys.has(key)) continue;
    else if (room <= 0) problem = 'max';
    else {
      paths.push(path);
      keys.add(key);
      room--;
    }
  }
  return { paths, problem };
}

/** The label of each checked path: its title, or the path with a hint when guests see no page there. */
export function guestPageLabels(pages: { url: string; title: string }[], hiddenText: string): Record<string, { title: string; subTitle?: string }> {
  return Object.fromEntries(pages.map(({ url, title }) => [url, title ? { title } : { title: url, subTitle: hiddenText }]));
}

/** The values and texts of the footer select: «none» first; a stored footer that is not offered stays selectable. */
export function footerSelectOptions(
  footers: FooterChoice[], storedKey: string, noneLabel: string, unknownLabel: string,
): { keys: string[]; labels: string[] } {
  const options = [{ key: '', name: noneLabel }, ...footers];
  if (storedKey && !footers.some((f) => f.key === storedKey)) options.push({ key: storedKey, name: unknownLabel });
  return { keys: options.map((o) => o.key), labels: options.map((o) => o.name) };
}
