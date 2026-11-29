const MAX_LOCAL_PART = 64;
const LOCAL_PART_PATTERN = /^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/;
/** Several of these (admin, administrator, hostmaster, postmaster, webmaster) prove domain control to certificate authorities. */
const RESERVED_LOCAL_PARTS: readonly string[] = [
  'info', 'postmaster', 'abuse', 'hostmaster', 'webmaster', 'noreply', 'no-reply',
  'admin', 'administrator', 'root', 'security', 'mailer-daemon', 'ssl-admin', 'support', 'dmarc', 'mail',
];
const reservedKey = (v: string): string => v.toLowerCase().replace(/[.-]/g, '');
const RESERVED_KEYS: ReadonlySet<string> = new Set(RESERVED_LOCAL_PARTS.map(reservedKey));

/** Proposes a mail local-part from a free-text name (e.g. a responsibility title). */
export function slugLocalPart(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFC')
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_LOCAL_PART)
    .replace(/-+$/g, '');
}

export function isValidLocalPart(localPart: string): boolean {
  return LOCAL_PART_PATTERN.test(localPart) && !localPart.includes('..');
}

export function isReservedLocalPart(localPart: string): boolean {
  return RESERVED_KEYS.has(reservedKey(localPart));
}

export function splitAddress(address: string): { localPart: string; domain: string } {
  const at = address.lastIndexOf('@');
  if (at < 0) return { localPart: address, domain: '' };
  return { localPart: address.slice(0, at), domain: address.slice(at + 1) };
}
