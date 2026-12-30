import { Signal } from '@angular/core';

const PFX = '@subject/org/feature.';

export const ORG_I18N_KEYS = {
  orgs:                            PFX + 'orgs',
  empty:                           PFX + 'empty',
  name:                            '@name.label',
  phone:                           '@phone',
  email:                           '@email',
  copy_email_conf:                 PFX + 'copy.email.conf',
  create:                          PFX + 'create.label',
  delete:                          PFX + 'delete.label',
  delete_confirm:                  PFX + 'delete.confirm',
  delete_conf:                     PFX + 'delete.conf',
  delete_error:                    PFX + 'delete.error',
  update:                          PFX + 'update.label',
  view:                            PFX + 'view.label',
  
  as_title:                        '@actionsheet.title',
  cancel:                          '@cancel',
  ok:                              '@ok',
  save:                            '@save.label',

  okey_label:                      PFX + 'okey.label',
  okey_placeholder:                PFX + 'okey.placeholder',
  okey_helper:                     PFX + 'okey.helper',
  name_label:                      PFX + 'name.label',
  name_placeholder:                PFX + 'name.placeholder',
  name_helper:                     PFX + 'name.helper',
  taxId_label:                     PFX + 'taxId.label',
  taxId_placeholder:               PFX + 'taxId.placeholder',
  taxId_helper:                    PFX + 'taxId.helper',
  bexioId_label:                   PFX + 'bexioId.label',
  bexioId_placeholder:             PFX + 'bexioId.placeholder',
  bexioId_helper:                  PFX + 'bexioId.helper',
  notes_label:                     PFX + 'notes.label',
  notes_placeholder:               PFX + 'notes.placeholder',
  dateOfFoundation_label:          PFX + 'dateOfFoundation.label',
  dateOfFoundation_placeholder:    PFX + 'dateOfFoundation.placeholder',
  dateOfFoundation_helper:         PFX + 'dateOfFoundation.helper',
  dateOfLiquidation_label:         PFX + 'dateOfLiquidation.label',
  dateOfLiquidation_placeholder:   PFX + 'dateOfLiquidation.placeholder',
  dateOfLiquidation_helper:        PFX + 'dateOfLiquidation.helper',
  date_analysis_hint_foundation:   PFX + 'dateAnalysis.hint.foundation',
  date_analysis_hint_liquidation:  PFX + 'dateAnalysis.hint.liquidation',

  streetName_label:                PFX + 'streetName.label',
  streetName_placeholder:          PFX + 'streetName.placeholder',
  streetName_helper:               PFX + 'streetName.helper',
  streetNumber_label:              PFX + 'streetNumber.label',
  streetNumber_placeholder:        PFX + 'streetNumber.placeholder',
  streetNumber_helper:             PFX + 'streetNumber.helper',
  countryCode_label:               PFX + 'countryCode.label',
  countryCode_placeholder:         PFX + 'countryCode.placeholder',
  countryCode_helper:              PFX + 'countryCode.helper',
  countryCode_search:              PFX + 'countryCode.search',
  countryCode_empty:              PFX + 'countryCode.empty',
  zipCode_label:                   PFX + 'zipCode.label',
  zipCode_placeholder:             PFX + 'zipCode.placeholder',
  zipCode_helper:                  PFX + 'zipCode.helper',
  city_label:                      PFX + 'city.label',
  city_placeholder:                PFX + 'city.placeholder',
  city_helper:                     PFX + 'city.helper',
  url_label:                       PFX + 'url.label',
  url_placeholder:                 PFX + 'url.placeholder',
  url_helper:                      PFX + 'url.helper',
  email_label:                     PFX + 'email.label',
  email_placeholder:               PFX + 'email.placeholder',
  phone_label:                     PFX + 'phone.label',
  phone_placeholder:               PFX + 'phone.placeholder',

  // zefix-lookup (org/ui) — receives the full OrgI18n as [i18n]
  zefix_title:                     PFX + 'zefix.title',
  zefix_empty:                     PFX + 'zefix.empty',
  zefix_search_error:              PFX + 'zefix.search_error',
  zefix_details_error:             PFX + 'zefix.details_error',

  // org_type: resolved by cat-select

} satisfies Record<string, string>;

export type OrgI18n = { [K in keyof typeof ORG_I18N_KEYS]: Signal<string> };
