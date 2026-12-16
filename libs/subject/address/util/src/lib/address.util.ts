import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import { ToastController } from '@ionic/angular/lazy';

import { AddressModel, DirectoryEntry, isSensitiveScalarChannel, UserModel } from '@okr/shared-models';
import { copyToClipboard, formatIban, formatPhoneNumber, IbanFormat, showToast } from '@okr/shared-util-angular';
import { isSyntheticLoginEmail } from '@okr/user-util';
import { addressIdentity, addressValueKey, die, getCountryName, hasRole, isType, pickCurrentFavoritePostal, replaceEndingSlash, replaceSubstring } from '@okr/shared-util-core';

/*-------------------------- address visibility ------------------------------*/

/**
 * Whether the viewer streams the RAW `addresses` collection or the sanitized
 * `address-directory` projection (spec 1.19 §A4, D-P4-1 as amended 2026-07-27).
 * Raw = the owner, privileged/admin, memberAdmin, and the admin-guarded 'all'
 * list route; everyone else reads the projection.
 */
export function readsAddressVault(user: UserModel | undefined, parentKey: string): boolean {
  if (parentKey === 'all') return true; // that list route is admin-guarded
  const isOwner = !!user?.personKey && parentKey === `person.${user.personKey}`;
  const isPrivileged = user?.roles?.['privileged'] === true
    || user?.roles?.['admin'] === true
    || user?.roles?.['memberAdmin'] === true;
  return isOwner || isPrivileged;
}

/**
 * Whether the row is also held by another tenant (spec 1.193). Postal rows never count: they carry
 * all clubs of their person and are archived, not forked.
 */
export function isSharedRow(address: Pick<AddressModel, 'addressChannel' | 'tenants'>, tenantId: string): boolean {
  if (address.addressChannel === 'postal') return false;
  return (address.tenants ?? []).some((tenant) => tenant !== tenantId);
}

/**
 * Whether an edit must fork the shared row (spec 1.193, D-AD-6). Only a changed VALUE forks: equal
 * values converge into one row by the merge trigger, so a fork that keeps the value would be merged
 * straight back. Compared against the freshly read stored row; where either side has no identity, the raw value
 * fields decide (`addressValueKey`). The owner edits the shared row itself.
 */
export function mustForkOnEdit(
  stored: Pick<AddressModel, 'addressChannel' | 'tenants' | 'parentKey'> & Partial<AddressModel>,
  edited: Partial<AddressModel>,
  tenantId: string,
  currentUser?: Pick<UserModel, 'personKey'>,
): boolean {
  if (!isSharedRow(stored, tenantId) || isOwnAddress(stored, currentUser)) return false;
  const before = addressIdentity(stored);
  const after = addressIdentity(edited);
  // no identity on either side (a phone fragment, a cleared value): compare what the fields carry,
  // so a value edit on such a row still forks instead of reaching every tenant
  if (before === undefined || after === undefined) return addressValueKey(stored) !== addressValueKey(edited);
  return before !== after;
}

/** Whether the address belongs to the signed-in user's own person. */
export function isOwnAddress(address: Pick<AddressModel, 'parentKey'>, currentUser?: Pick<UserModel, 'personKey'>): boolean {
  const personKey = currentUser?.personKey;
  return !!personKey && address.parentKey === `person.${personKey}`;
}

/**
 * Whether a newly created address should be flagged as its channel's favorite
 * — the "main address (visible to members)" of that channel (decided
 * 2026-07-27). Members see exactly one address per channel, so a channel
 * without a flagged favorite falls back to an arbitrary first entry; flagging
 * the first one makes the person's own choice explicit instead.
 * CC and archived addresses are never member-facing, so they never qualify.
 */
export function shouldBecomeFavorite(address: AddressModel, siblings: AddressModel[]): boolean {
  if (address.isCc || address.isArchived) return false;
  return !siblings.some((sibling) =>
    sibling.okey !== address.okey
    && sibling.addressChannel === address.addressChannel
    && sibling.isFavorite && !sibling.isCc && !sibling.isArchived);
}

/**
 * How a just-saved address made the user's OWN favorite email diverge from the
 * email they log in with — the trigger to ask for a login-email change (the login
 * lives in Firebase Auth, only an admin can change it). Two ways to diverge:
 * 'changed'   — another/edited address became the favorite email
 * 'unfavored' — the login address itself lost its favorite flag, leaving the login
 *               email pointing at a non-favorite (or at no) contact address.
 */
export function loginEmailDivergence(address: AddressModel, personKey?: string, loginEmail?: string): 'changed' | 'unfavored' | undefined {
  if (!personKey || !loginEmail || !address.email) return undefined;
  // a Benutzername account (spec 1.71): its login is not an address, so no address can "diverge" from it
  if (isSyntheticLoginEmail(loginEmail)) return undefined;
  if (address.addressChannel !== 'email' || address.isArchived) return undefined;
  if (address.parentKey !== 'person.' + personKey) return undefined;
  const isLoginEmail = address.email.toLowerCase() === loginEmail.toLowerCase();
  if (address.isFavorite) return isLoginEmail ? undefined : 'changed';
  return isLoginEmail ? 'unfavored' : undefined;
}

/*-------------------------- address creation --------------------------------*/

/**
 * Materialize an address-directory DirectoryEntry (spec 1.19 Phase 4) as an
 * AddressModel for the contact UI. Used when the viewer reads the projection
 * instead of the raw addresses collection (non-owner, non-privileged): the
 * entry carries exactly the registered-visible fields; everything else stays
 * at model defaults. okey is the REAL address doc id, so actions (mailto/tel,
 * map) behave identically.
 */
/**
 * The one postal address of a parent that a member may see, taken from the
 * `address-directory` projection: the flagged favorite, else the first non-CC postal
 * entry. Used wherever a viewer without raw vault access (see {@link readsAddressVault})
 * needs the postal address — e.g. "show on map".
 */
export function getDirectoryPostalAddress(entries: DirectoryEntry[] | undefined, tenantId: string, parentKey: string): AddressModel | undefined {
  const postals = (entries ?? []).filter((entry) => entry.addressChannel === 'postal' && !entry.isCc);
  const entry = postals.find((postal) => postal.isFavorite) ?? postals[0];
  return entry ? directoryEntryToAddress(entry, tenantId, parentKey) : undefined;
}

export function directoryEntryToAddress(entry: DirectoryEntry, tenantId: string, parentKey: string): AddressModel {
  const address = new AddressModel(tenantId);
  address.okey = entry.addressOkey;
  address.parentKey = parentKey;
  address.addressChannel = entry.addressChannel;
  address.addressChannelLabel = entry.addressChannelLabel;
  address.addressUsage = entry.addressUsage;
  address.addressUsageLabel = entry.addressUsageLabel;
  address.isFavorite = entry.isFavorite;
  address.isCc = entry.isCc;
  address.email = entry.email;
  address.phone = entry.phone;
  address.streetName = entry.streetName;
  address.streetNumber = entry.streetNumber;
  address.addressValue2 = entry.addressValue2;
  address.zipCode = entry.zipCode;
  address.city = entry.city;
  address.countryCode = entry.countryCode;
  address.url = entry.url;
  address.index = getAddressIndex(address);
  return address;
}

/**
 * Generic function to create a favorite address of type email, phone, web, or postal
 * @param channel 
 * @param usage 
 * @param value 
 * @param tenantId 
 * @param streetNumber optional, only needed for postal
 * @param addressValue2  optional, only needed by postal
 * @param zipCode  optional, only needed for postal
 * @param city  optional, only needed for postal
 * @param countryCode  optional, only needed for postal
 * @returns 
 */
export function createFavoriteAddress(channel: string, usage: string, value: string, tenantId: string, streetNumber?: string, addressValue2?: string, zipCode?: string, city?: string, countryCode?: string): AddressModel {
  const address = new AddressModel(tenantId);
  address.addressUsage = usage;
  address.addressChannel = channel;
  address.isFavorite = true;
  address.isCc = false;
  address.isArchived = false;
  address.isValidated = false;
  return saveAddressValue(address, value, streetNumber, addressValue2, zipCode, city, countryCode)
}


export function saveAddressValue(address: AddressModel, value: string, streetNumber?: string, addressValue2?: string, zipCode?: string, city?: string, countryCode?: string): AddressModel {
  switch (address.addressChannel) {
    case 'email': address.email = value; break;
    case 'phone': address.phone = value; break;
    case 'web': address.url = value; break;
    case 'postal': 
      address.streetName = value;
      address.streetNumber = streetNumber ?? '';
      address.addressValue2 = addressValue2 ?? '';
      address.zipCode = zipCode ?? '';
      address.city = city ?? '';
      address.countryCode = countryCode ?? 'CH';
      break;
  }
  return address;
}

/**
 * Create a favorite email address.
 * @param usage the usage of the email address (e.g. home, work)
 * @param email the email address
 * @param tenantId the tenant ID
 * @returns the AddressModel of the email address
 */
export function createFavoriteEmailAddress(usage: string, email: string, tenantId: string): AddressModel {
  return createFavoriteAddress('email', usage, email, tenantId);
}

/**
 * Create a favorite phone address.
 * @param addressUsage the usage of the phone number (e.g. home, work, mobile)
 * @param phone the phone number
 * @param tenantId the tenant ID
 * @returns the AddressModel of the phone number
 */
export function createFavoritePhoneAddress(usage: string, phone: string, tenantId: string): AddressModel {
  return createFavoriteAddress('phone', usage, phone, tenantId);
}

/**
 * Create a favorite web address (URL)
 * @param addressUsage the usage of the web address (e.g. home, work)
 * @param url the URL of the web address
 * @param tenantId the tenant ID
 * @returns the AddressModel of the web address
 */
export function createFavoriteWebAddress(usage: string, url: string, tenantId: string): AddressModel {
  return createFavoriteAddress('web', usage, url, tenantId);
}

/**
 * Create a postal address.
 * @param addressUsage
 * @param street
 * @param addressValue2
 * @param zipCode
 * @param city
 * @param countryCode
 * @param isFavorite
 * @param isValidated
 * @param isCc
 * @param isTest
 * @param isArchived
 * @returns the AddressModel of the postal address
 */
export function createPostalAddress(tenantId: string, usage: string, streetName: string, streetNumber: string, addressValue2: string, zipCode: string, city: string, countryCode: string, isFavorite = false, isValidated = false, isCc = false, isArchived = false): AddressModel {
  const address = createFavoriteAddress('postal', usage, streetName, tenantId, streetNumber, addressValue2, zipCode, city, countryCode);
  address.isFavorite = isFavorite;
  address.isCc = isCc;
  address.isArchived = isArchived;
  address.isValidated = isValidated;
  return address;
}

/**
 * Create a favorite postal address.
 * @param addressUsage the usage of the address (e.g. home, work, mobile)
 * @param streetName, the street name
 * @param streetNumber, the street number
 * @param zipCode, a zip code
 * @param city, a city name
 * @param countryCode a country code, CH by default
 * @param tenantId the tenant ID
 * @returns the address model of the favorite postal address
 */
export function createFavoritePostalAddress(addressUsage: string, streetName: string, streetNumber: string, zipCode: string, city: string, countryCode: string, tenantId: string): AddressModel {
  return createPostalAddress(tenantId, addressUsage, streetName, streetNumber, '', zipCode, city, countryCode, true);
}

/*-------------------------- typing and retrieval of address values --------------------------------*/
export function isAddress(address: unknown, tenantId: string): address is AddressModel {
  return isType(address, new AddressModel(tenantId));
}

export function getAddressValueByChannel(address: AddressModel): string {
  if (address.addressChannel === undefined) die('AddressUtil.getAddressValueByChannel: addressChannel is mandatory');

  // make some corrections of user input
  // street:  replace str. with strasse
  if (address.streetName) {
    address.streetName = replaceSubstring(address.streetName ?? '', 'str.', 'strasse');
  }
  if (address.url) {
    // strip social media prefixes so only the handle/path is stored (prefix re-added at browse time)
    address.url = replaceSubstring(address.url, 'twitter.com/', '');
    address.url = replaceSubstring(address.url, 'www.xing.com/profile/', '');
    address.url = replaceSubstring(address.url, 'www.facebook.com/', '');
    address.url = replaceSubstring(address.url, 'www.linkedin.com/in/', '');
    address.url = replaceSubstring(address.url, 'www.instagram.com/', '');
    address.url = replaceEndingSlash(address.url);
    // Note: https:// is NOT stripped — web channel URLs are stored with the full protocol
  }
  if (address.phone) {
    address.phone = replaceSubstring(address.phone, 'tel:', '');
  }
  if (address.email) {
    address.email = replaceSubstring(address.email, 'mailto:', '');
  }
  switch (address.addressChannel) {
    case 'phone': return address.phone ?? '';
    case 'email': return address.email ?? '';
    case 'postal': return (address.streetName ?? '') + (address.streetNumber ?? '');
    case 'bankaccount': return formatIban(address.iban ?? '', IbanFormat.Electronic);
    default: return address.url ?? '';
  }
}


/**
 * Normalize channel-specific values before storing an address.
 * For phone numbers this strips any 'tel:' prefix and formats the number into
 * international format (e.g. '+49 1512 3456789'), so foreign and Swiss numbers
 * are stored consistently. Unparseable numbers are kept as entered.
 * @param address the address to normalize (mutated in place and returned)
 * @returns the normalized address
 */
export function normalizeAddressValue(address: AddressModel): AddressModel {
  if (address.addressChannel === 'phone' && address.phone) {
    address.phone = formatPhoneNumber(replaceSubstring(address.phone, 'tel:', ''));
  }
  return address;
}

/**
 * Copy an address to the clipboard.
 * @param toastController used to show a confirmation message
 * @param address the address to copy
 */
export async function copyAddress(toastController: ToastController, address: AddressModel, lang: string, confMsg: string): Promise<void> {
  await copyToClipboard(stringifyAddress(address, lang));
  await showToast(toastController, confMsg);
}

export function stringifyAddress(address: AddressModel, lang = 'de'): string {
  if (!address) return '';
  switch (address.addressChannel) {
    case 'email': 
      return address.email;
    case 'phone':
      return formatPhoneNumber(address.phone);
    case 'postal': 
      return stringifyPostalAddress(address, lang);
    case 'bankaccount':
      return formatIban(address.iban, IbanFormat.Friendly);
    case 'twint':
      return '';
    default: 
      return address.url;
  }
}

export function stringifyPostalAddress(address: AddressModel, lang: string): string {
  if (!address || address.addressChannel !== 'postal') return '';
  const countryName = getCountryName(address.countryCode, lang);
  return !countryName ? `${address.streetName} ${address.streetNumber}, ${address.zipCode} ${address.city}` : `${address.streetName} ${address.streetNumber}, ${address.zipCode} ${address.city}, ${countryName}`;
}

/*-------------------------- action helpers --------------------------------*/

/**
 * Browse to a URL.
 * @param url
 * @param prefix a URL prefix that is defined by the channel type (e.g. https://twitter.com for type Twitter)
 */
export async function browseUrl(url: string, prefix = ''): Promise<void> {
  const fullUrl = prefix + url;

  // mailto:/tel:/sms: are handled by the OS (Mail, phone/FaceTime), not an in-app or new-tab
  // browser. Routing them through Browser.open → window.open('_blank') opens a blank tab and,
  // on Safari, is silently popup-blocked when invoked outside a user gesture (e.g. after an
  // ActionSheet dismiss), so the action does nothing. Navigate the top frame instead — Safari
  // and the Capacitor webview both hand these schemes to the OS without a popup.
  if (/^(mailto|tel|sms):/i.test(fullUrl)) {
    if (typeof window !== 'undefined') {
      window.location.href = fullUrl;
    }
    return;
  }

  try {
    await Browser.open({ url: fullUrl });
  } catch (err) {
    // Fallback for web or when Browser.open fails
    if (typeof window !== 'undefined') {
      window.open(fullUrl, '_blank');
    } else {
      throw err;
    }
  }
}

/**
 * Resolve the external http(s) URL for a web/social address channel (the same mapping
 * that {@link browseUrl} is called with in the store). Returns undefined for non-web channels.
 */
export function getWebUrl(address: AddressModel): string | undefined {
  switch (address.addressChannel) {
    case 'web':       return address.url.startsWith('https://') ? address.url : 'https://' + address.url;
    case 'twitter':   return 'https://twitter.com/' + address.url;
    case 'xing':      return 'https://www.xing.com/profile/' + address.url;
    case 'facebook':  return 'https://www.facebook.com/' + address.url;
    case 'linkedin':  return 'https://www.linkedin.com/in/' + address.url;
    case 'instagram': return 'https://www.instagram.com/' + address.url;
    default:          return undefined;
  }
}

/**
 * Open an external http(s) URL. On the web this MUST be called synchronously from a user-gesture
 * handler (e.g. an ActionSheet button handler): Safari blocks window.open outside transient
 * activation, so calling it after an overlay dismiss silently does nothing. On native there is no
 * popup restriction, so the in-app browser is used.
 */
export function openExternalUrl(fullUrl: string): void {
  if (Capacitor.isNativePlatform()) {
    void Browser.open({ url: fullUrl });
    return;
  }
  if (typeof window !== 'undefined') {
    window.open(fullUrl, '_blank');
  }
}

/*-------------------------- favorite address cache --------------------------------*/
/**
 * Derive the cached fav* address values from a list of addresses (client-side equivalent
 * of the Cloud Function getFavoriteAddressInfo).
 * Only favorite addresses are considered; for each channel the last favorite wins.
 */
export function computeFavoriteAddressInfo(addresses: AddressModel[]): {
  favEmail: string;
  favPhone: string;
  favZipCode: string;
} {
  const info = { favEmail: '', favPhone: '', favZipCode: '' };
  for (const a of addresses.filter(a => a.isFavorite)) {
    switch (a.addressChannel) {
      case 'email':  info.favEmail = a.email ?? ''; break;
      case 'phone':  info.favPhone = a.phone ?? ''; break;
    }
  }
  // spec 1.164 §7.3: the favorite flag marks the residence; a past/future favorite resolves to the current row
  const postalFlagged = addresses.some(a => a.addressChannel === 'postal' && !a.isArchived && a.isFavorite);
  if (postalFlagged) info.favZipCode = pickCurrentFavoritePostal(addresses)?.zipCode ?? '';
  return info;
}

/*-------------------------- search index --------------------------------*/
/**
 * Create an index entry for a given address based on its values.
 *
 * `p:` carries the parentKey (`person.<okey>` / `org.<okey>`) and `o:` the
 * owner's resolved name. Without them the global address list — which groups its
 * rows by owner — could not be searched by owner at all: typing a person's name
 * matched only those addresses whose VALUE happened to contain it (an email or a
 * website), silently returning a nonsense subset of that person's addresses.
 *
 * `ownerName` is resolved server-side by `onAddressChange`, which is the only
 * place that sees every write path and can keep the name current: a person or
 * org rename would otherwise leave every one of their address indexes stale
 * (`onPersonChange`/`onOrgChange` re-index on rename). Client callers may omit
 * it — the CF fills it in on the next write.
 *
 * The sensitive scalar channels (ssn/dob/dod) are deliberately NOT indexed by
 * value — an AHV number or a birth date must never end up in a substring-
 * searchable field (spec 1.19). They keep `p:` and `o:`, so they can still be
 * found by owner.
 * @param address the address for which to create the index
 * @param ownerName the resolved name of the parent person/org (optional)
 * @returns the index string
 */
export function getAddressIndex(address: AddressModel, ownerName = ''): string {
  return `n:${getAddressIndexValue(address)} p:${address.parentKey ?? ''} o:${ownerName.trim()}`;
}

/**
 * The value part of the search index. Every field is coalesced: Firestore reads
 * skip model defaults, so a legacy document can be missing any of them.
 */
function getAddressIndexValue(address: AddressModel): string {
  if (isSensitiveScalarChannel(address.addressChannel)) return '';
  switch (address.addressChannel) {
    case 'phone':
      return (address.phone ?? '').replace(/\s/g, '');
    case 'email':
      return address.email ?? '';
    case 'postal':
      return `${address.streetName ?? ''}${address.streetNumber ?? ''}${address.countryCode ?? ''}${address.zipCode ?? ''}${address.city ?? ''}`;
    case 'bankaccount':
      return formatIban(address.iban ?? '', IbanFormat.Electronic);
    default:
      return address.url ?? '';
  }
}

export function getAddressIndexInfo(): string {
  return 'n:addressValue p:parentKey o:ownerName';
}




/**
 * «Daten extrahieren» (spec 1.230) creates and completes persons and organisations, so it is for those who maintain
 * member data. The text of the website goes to Gemini: only a tenant with this integration switched on gets the action.
 * @param integrations AppConfig.integrations, missing on older configs
 */
export function canExtractFromWeb(address: AddressModel, currentUser: UserModel | undefined, integrations: Record<string, boolean> | undefined): boolean {
  return address.addressChannel === 'web' && !!address.url
    && /^(person|org)\../.test(address.parentKey ?? '')
    && integrations?.['gemini'] === true
    && (hasRole('memberAdmin', currentUser) || hasRole('privileged', currentUser));
}
