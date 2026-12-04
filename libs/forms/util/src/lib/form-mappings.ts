import { FormMapping } from '@okr/shared-models';

export const FORM_MAPPINGS: FormMapping[] = [
  {
    mappingKey: 'applications.default',
    label: 'Applications',
    modelType: 'ApplicationModel',
    collectionName: 'applications',
    defaults: { state: 'applied', source: 'form', applicationFor: 'membership' },
    propertiesField: 'properties',
  },
  {
    mappingKey: 'applications.junior',
    label: 'Applications (Junioren)',
    modelType: 'ApplicationModel',
    collectionName: 'applications',
    defaults: { state: 'applied', source: 'form', applicationAs: 'youth', applicationFor: 'membership' },
    propertiesField: 'properties',
  },
  {
    // 1.125 B / D-W4 — the course registration: an application FOR a course. `applicationFor: 'course'`
    // keeps `accept()` from creating a member; the course itself is the typed property `courseId`
    // (an implicit field, resolved server-side from the section). Mirrored in
    // the inlined whitelist in `apps/functions/src/forms/index.ts`.
    mappingKey: 'applications.course',
    label: 'Applications (Kurse)',
    modelType: 'ApplicationModel',
    collectionName: 'applications',
    defaults: { state: 'applied', source: 'form', applicationFor: 'course' },
    propertiesField: 'properties',
  },
  {
    // C5 §2 — the kring.ch lead form. The only mapping whose target is not a single document:
    // `submitForm` dispatches it to `createProspect`, which writes the prospect AND its contact
    // details into the address vault (`parentKey = 'prospect.<okey>'`). Never give a prospect a
    // loose email field. Mirrored in the inlined whitelist in `apps/functions/src/forms/index.ts`.
    // 1.192: besides the contact fields the form may carry `newsletter` (boolean checkbox) and an
    // implicit `groupKey` with a DEFAULT value (not section-only: the form needs no section); ticked + a live
    // group → `submitProspectForm` also creates a newsletter signup carrying the prospect's key (double opt-in). The mapping itself lists no fields.
    mappingKey: 'prospects.default',
    label: 'Prospects (kring.ch)',
    modelType: 'ProspectModel',
    collectionName: 'prospects',
    defaults: { source: 'kring.ch' },
  },
  {
    // 1.169 §5.2 — the newsletter sign-up. NOT written by the generic collection path: `submitForm`
    // dispatches it to `createNewsletterSignup`, which stores a pending double-opt-in doc (no person yet).
    // Its `groupKey` is a section-only implicit field. Mirrored in the inlined whitelist in
    // `apps/functions/src/forms/index.ts` — edit BOTH copies.
    mappingKey: 'newsletterSignups.default',
    label: 'Newsletter',
    modelType: 'NewsletterSignup',
    collectionName: 'newsletterSignups',
    defaults: {},
  },
  {
    // §6b / O1 — the boathouse reservation, converted from ReservationApplyModal. Like
    // `prospects.default` this is NOT written by the generic collection path: a reservation
    // carries typed avatars (reserver, resource) and a built search index, so `submitForm`
    // dispatches it to `createBoathouseReservation`, which also enforces the two cross-field
    // rules the builder's per-field validators cannot express. Mirrored in the inlined
    // whitelist in `apps/functions/src/forms/index.ts`.
    mappingKey: 'reservations.boathouse',
    label: 'Reservation Bootshaus',
    modelType: 'ReservationModel',
    collectionName: 'reservations',
    defaults: { state: 'initial' },
  },
];

export function getFormMapping(mappingKey: string): FormMapping | undefined {
  return FORM_MAPPINGS.find(m => m.mappingKey === mappingKey);
}
