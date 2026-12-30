import { AddressModel, OrgModel } from '@okr/shared-models';
import { addIndexElement, DateAnalysisRow, isOngoing } from '@okr/shared-util-core';
import { DEFAULT_CITY, DEFAULT_COUNTRY, DEFAULT_DATE, DEFAULT_EMAIL, DEFAULT_ID, DEFAULT_KEY, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_ORG_TYPE, DEFAULT_PHONE, DEFAULT_STREETNAME, DEFAULT_STREETNUMBER, DEFAULT_TAGS, DEFAULT_URL, DEFAULT_ZIP } from '@okr/shared-constants';

import { createFavoriteEmailAddress, createFavoritePhoneAddress, createFavoritePostalAddress, createFavoriteWebAddress } from '@okr/subject-address-util';

import { OrgNewFormModel } from './org-new-form.model';

/*-------------------------- NEW ORG --------------------------------*/
export function convertFormToNewOrg(vm: OrgNewFormModel, tenantId: string): OrgModel {
  const org = new OrgModel(tenantId);
  org.okey = DEFAULT_KEY;
  org.name = vm.name ?? DEFAULT_NAME;
  org.type = vm.type ?? DEFAULT_ORG_TYPE;
  org.dateOfFoundation = vm.dateOfFoundation ?? DEFAULT_DATE;
  org.dateOfLiquidation = vm.dateOfLiquidation ?? DEFAULT_DATE;
  org.taxId = vm.taxId ?? DEFAULT_ID;
  org.notes = vm.notes ?? DEFAULT_NOTES;
  org.bexioId = vm.bexioId ?? DEFAULT_ID;
  org.tags = vm.tags ?? DEFAULT_TAGS;

  return org;
}

export function convertNewOrgFormToEmailAddress(vm: OrgNewFormModel, tenantId: string): AddressModel {
  return createFavoriteEmailAddress('work', vm.email ?? DEFAULT_EMAIL, tenantId);
}

export function convertNewOrgFormToPhoneAddress(vm: OrgNewFormModel, tenantId: string): AddressModel {
  return createFavoritePhoneAddress('work', vm.phone ?? DEFAULT_PHONE, tenantId);
}

export function convertNewOrgFormToWebAddress(vm: OrgNewFormModel, tenantId: string): AddressModel {
  return createFavoriteWebAddress('work', vm.url ?? DEFAULT_URL, tenantId);
}

export function convertNewOrgFormToPostalAddress(vm: OrgNewFormModel, tenantId: string): AddressModel {
  return createFavoritePostalAddress('work', vm.streetName ?? DEFAULT_STREETNAME, vm.streetNumber ?? DEFAULT_STREETNUMBER, vm.zipCode ?? DEFAULT_ZIP, vm.city ?? DEFAULT_CITY, vm.countryCode ?? DEFAULT_COUNTRY, tenantId);
}


/*-------------------------- search index --------------------------------*/
/**
 * Create an index entry for a given organization based on its values.
 * @param org the organization to generate the index for 
 * @returns the index string
 */
export function getOrgIndex(org: OrgModel): string {
  let _index = '';
  _index = addIndexElement(_index, 'n', org.name);
  _index = addIndexElement(_index, 'z', org.favZipCode);
  _index = addIndexElement(_index, 'ot', org.type);
  _index = addIndexElement(_index, 'dof', org.dateOfFoundation);
  return _index;
}

/**
 * Returns a string explaining the structure of the index.
 * This can be used in info boxes on the GUI.
 */
export function getOrgIndexInfo(): string {
  return 'n:name z:zipCode ot:orgType dof:dateOfFoundation';
}

/*-------------------------- DATE ANALYSIS --------------------------------*/
/**
 * The orgs that belong to the given kind of date, with that date ('' when it is not known):
 * - foundation: every org
 * - liquidation: the orgs with a date of liquidation; an org without one still exists
 */
export function orgDateCandidates(orgs: OrgModel[], kind: 'foundation' | 'liquidation'): DateAnalysisRow[] {
  return orgs
    .filter((org) => kind === 'foundation' || (!!org.dateOfLiquidation && !isOngoing(org.dateOfLiquidation)))
    .map((org) => ({
      id: org.okey,
      avatarKey: `org.${org.okey}`,
      firstName: '',
      name: org.name,
      date: (kind === 'foundation' ? org.dateOfFoundation : org.dateOfLiquidation) ?? '',
    }));
}
