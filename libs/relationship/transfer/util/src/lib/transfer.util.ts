import { AvatarInfo, PersonModel, ResourceModel, TransferModel } from '@okr/shared-models';
import { addIndexElement, DateFormat, getAvatarInfo, getAvatarInfoArray, getAvatarKeys, getAvatarNames, getTodayStr, isType } from '@okr/shared-util-core';

export function isTransfer(transfer: unknown, tenantId: string): transfer is TransferModel {
  return isType(transfer, new TransferModel(tenantId));
}

/**
 * A transfer prefilled for a new entry: the person as subject and object, today as the date.
 * @param resource the tenant's default resource; a tenant without resources (e.g. a gift list) has none,
 *                 then the resource stays empty and its name is typed as free text
 */
export function newTransfer(tenantId: string, person: PersonModel, resource?: ResourceModel): TransferModel {
  const transfer = new TransferModel(tenantId);
  transfer.subjects = getAvatarInfoArray(person, 'person');
  transfer.objects = getAvatarInfoArray(person, 'person');
  transfer.resource = getAvatarInfo(resource, 'resource') ?? transfer.resource;
  transfer.dateOfTransfer = getTodayStr(DateFormat.StoreDate);
  return transfer;
}

/** The name of the transferred resource: a selected resource carries it in name2, imported free text in name1. */
export function getTransferResourceName(resource?: AvatarInfo): string {
  return resource?.name2 || resource?.name1 || '';
}

export function getName(modelType: 'person' | 'org', name1: string, name2: string): string {
  // tbd: consider NameDisplay
  if (modelType === 'person') {
    return `${name1} ${name2}`;
  } else {
    return name2;
  }
}

  /*-------------------------- search index --------------------------------*/
  /**
   * Create an index entry for a given organization based on its values.
   * @param org the organization to generate the index for 
   * @returns the index string
   */
export function getTransferIndex(transfer: TransferModel): string {
  let _index = '';
  _index = addIndexElement(_index, 'sn', getAvatarNames(transfer.subjects));
  _index = addIndexElement(_index, 'sk', getAvatarKeys(transfer.subjects));
  _index = addIndexElement(_index, 'on', getAvatarNames(transfer.objects));
  _index = addIndexElement(_index, 'ok', getAvatarKeys(transfer.objects));
  _index = addIndexElement(_index, 'rn', getTransferResourceName(transfer.resource));
  _index = addIndexElement(_index, 'rk', transfer.resource.key);
  return _index;
}

/**
 * Returns a string explaining the structure of the index.
 * This can be used in info boxes on the GUI.
 */
export function getTransferIndexInfo(): string {
  return 'sn:subjectName sk:subjectKey ok:objectKey on:objectName rk:resourceKey rn:resourceName';
}
