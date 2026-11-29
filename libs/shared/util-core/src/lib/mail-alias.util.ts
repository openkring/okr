const MAX_LOCAL_PART = 64;
const LOCAL_PART_PATTERN = /^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/;
const RESERVED_LOCAL_PARTS: readonly string[] = ['info', 'postmaster', 'abuse', 'hostmaster', 'webmaster', 'noreply', 'no-reply'];

/** Proposes a mail local-part from a free-text name (e.g. a responsibility title). */
export function slugLocalPart(name: string): string {
  return name
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_LOCAL_PART)
    .replace(/-+$/g, '');
}

export function isValidLocalPart(localPart: string): boolean {
  return LOCAL_PART_PATTERN.test(localPart) && !localPart.includes('..');
}

export function isReservedLocalPart(localPart: string): boolean {
  return RESERVED_LOCAL_PARTS.includes(localPart);
}

export function splitAddress(address: string): { localPart: string; domain: string } {
  const at = address.lastIndexOf('@');
  if (at < 0) return { localPart: address, domain: '' };
  return { localPart: address.slice(0, at), domain: address.slice(at + 1) };
}
