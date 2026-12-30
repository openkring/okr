import type { CongratsTemplateFile, CongratsTemplateModel, CongratsVariant } from '@okr/shared-models';

/** Which drawing and salutation of a card template fits a person. */
export function congratsVariant(gender: string | undefined): CongratsVariant {
  return gender === 'female' || gender === 'male' ? gender : 'default';
}

const SALUTATIONS: Record<CongratsVariant, string> = { female: 'Liebe', male: 'Lieber', default: 'Hallo' };

/** Fills {vorname} and {anrede} in one pass, so that nothing inside a name is filled again. */
export function fillCongratsText(text: string, person: { firstName: string; gender?: string }): string {
  return text.replace(/\{(vorname|anrede)\}/g, (_, name: string) => (name === 'vorname' ? person.firstName : SALUTATIONS[congratsVariant(person.gender)]));
}

/** The drawing for a person: their own variant, else the one for everybody else, else none. */
export function templateFileFor(template: Pick<CongratsTemplateModel, 'files'>, gender: string | undefined): CongratsTemplateFile | undefined {
  return template.files?.[congratsVariant(gender)] ?? template.files?.default;
}
