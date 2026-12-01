/**
 * Was das Modal «Gast per E-Mail einladen» sammelt: wen (Name und E-Mail-Adresse) und mit
 * welchem Satz. Der Gast ist keine Person des Mandanten — die Funktion `inviteGuestByEmail`
 * legt ihn an (planning/specs/2026-12-01-jitsi-external-guests-spec.md, §5).
 */
export type InviteGuestFormData = {
  firstName: string;
  lastName: string;
  email: string;
  message: string;
};

export function newInviteGuestFormData(): InviteGuestFormData {
  return { firstName: '', lastName: '', email: '', message: '' };
}
