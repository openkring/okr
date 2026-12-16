import { normalizeName, toPersonalRelType } from '@okr/vcard-util';

export interface PersonalRelDraft {
  /** a key of the personalrel_type category */
  type: string;
  /** the website's own word, shown for type 'custom' */
  label: string;
  /** parentChild is stored with the parent as subject: true when the named relative is the parent */
  relativeIsParent: boolean;
}

// normalized word (no diacritics, lower case) → the relation kinds toPersonalRelType knows
const KIND_BY_WORD: Record<string, string> = {
  ehefrau: 'spouse', ehemann: 'spouse', frau: 'spouse', mann: 'spouse', gattin: 'spouse', gatte: 'spouse',
  partnerin: 'partner', partner: 'partner', lebenspartnerin: 'partner', lebenspartner: 'partner', lebensgefahrtin: 'partner', lebensgefahrte: 'partner',
  tochter: 'child', sohn: 'child', kind: 'child',
  mutter: 'parent', vater: 'parent',
  bruder: 'sibling', schwester: 'sibling',
  freund: 'friend', freundin: 'friend',
};
const RELATED = new Set(['neffe', 'nichte', 'onkel', 'tante', 'enkel', 'enkelin', 'cousin', 'cousine', 'grossmutter', 'grossvater', 'schwager', 'schwagerin']);

/** Translates the word a website uses for a relative into the tenant's relation types. */
export function toPersonalRelDraft(relation: string): PersonalRelDraft {
  const word = normalizeName(relation).replace(/ß/g, 'ss');
  if (RELATED.has(word)) return { type: 'related', label: relation, relativeIsParent: false };
  const kind = KIND_BY_WORD[word] ?? word;
  const type = toPersonalRelType(kind);
  return { type, label: type === 'custom' ? relation : '', relativeIsParent: kind === 'parent' || kind === 'mother' || kind === 'father' };
}
