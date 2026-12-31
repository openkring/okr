import { Signal } from '@angular/core';

const PFX = '@content/document/feature.personDocuments.';

export const PERSON_DOCUMENTS_I18N_KEYS = {
  title:          PFX + 'title',
  title_admin:    PFX + 'titleAdmin',
  intro:          PFX + 'intro',
  intro_admin:    PFX + 'introAdmin',
  add:            PFX + 'add',
  empty:          PFX + 'empty',
  load_error:     PFX + 'loadError',
  uploaded:       PFX + 'uploaded',
  upload_error:   PFX + 'uploadError',
  too_large:      PFX + 'tooLarge',
  download_error: PFX + 'downloadError',
  as_title:       '@actionsheet.title',
  download:       '@content/document/feature.download',
  delete:         '@content/document/feature.delete.label',
  delete_confirm: '@content/document/feature.delete.confirm',
  delete_conf:    '@content/document/feature.delete.conf',
  delete_error:   '@content/document/feature.delete.error',
  ok:             '@ok',
  cancel:         '@cancel',
} satisfies Record<string, string>;

export type PersonDocumentsI18n = { [K in keyof typeof PERSON_DOCUMENTS_I18N_KEYS]: Signal<string> };
