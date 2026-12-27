import { EsignRecord } from '@okr/shared-models';

/** A run on a contract file (`contract-document.<docKey>`); its file is kept with the contract. */
export function isContractRun(esign: EsignRecord): boolean {
  return esign.sourceRef?.startsWith('contract-document.') ?? false;
}
