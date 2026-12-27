import type { Type } from '@angular/core';

import type { ContractWizardPage } from './contract-wizard.page';

/**
 * Loads the wizard with its form renderer in a chunk of its own (lazy-loading skill, rule 3). The barrel does not export
 * the page: every route of this lib loads the barrel, so the contract list would load the wizard too.
 */
export async function loadContractWizardPage(): Promise<Type<ContractWizardPage>> {
  return (await import('./contract-wizard.page')).ContractWizardPage;
}
