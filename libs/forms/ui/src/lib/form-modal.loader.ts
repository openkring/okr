import type { Type } from '@angular/core';

import type { FormModal } from './form.modal';

/**
 * Loader for the form modal behind a button (lazy-loading skill, rule 3). Eager code imports this barrel statically,
 * so `import('@okr/forms-ui')` would keep the modal and every other export in the start bundle.
 */
export async function loadFormModal(): Promise<Type<FormModal>> {
  return (await import('./form.modal')).FormModal;
}
