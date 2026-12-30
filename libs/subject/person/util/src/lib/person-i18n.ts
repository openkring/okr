import { Signal } from '@angular/core';

const PFX = '@subject/person/feature.';

export const PERSON_I18N_KEYS = {
    persons:                    PFX + 'persons',
    empty:                      PFX + 'empty',
    details:                    PFX + 'details',
    addresses:                  PFX + 'addresses',
    misc:                       PFX + 'misc',

    // person form field keys (from @subject/person/ui)
    okey_label:                 PFX + 'okey.label',
    okey_placeholder:           PFX + 'okey.placeholder',
    okey_helper:                PFX + 'okey.helper',

    firstName_label:            PFX + 'firstName.label',
    firstName_placeholder:      PFX + 'firstName.placeholder',
    firstName_helper:           PFX + 'firstName.helper',

    lastName_label:             PFX + 'lastName.label',
    lastName_placeholder:       PFX + 'lastName.placeholder',
    lastName_helper:            PFX + 'lastName.helper',

    nickname_label:             PFX + 'nickname.label',
    nickname_placeholder:       PFX + 'nickname.placeholder',
    nickname_helper:            PFX + 'nickname.helper',

    title_label:                PFX + 'title.label',
    title_placeholder:          PFX + 'title.placeholder',
    title_helper:               PFX + 'title.helper',

    maidenName_label:           PFX + 'maidenName.label',
    maidenName_placeholder:     PFX + 'maidenName.placeholder',
    maidenName_helper:          PFX + 'maidenName.helper',

    ssnId_label:                PFX + 'ssnId.label',
    ssnId_placeholder:          PFX + 'ssnId.placeholder',
    ssnId_helper:               PFX + 'ssnId.helper',

    bexioId_label:              PFX + 'bexioId.label',
    bexioId_placeholder:        PFX + 'bexioId.placeholder',
    bexioId_helper:             PFX + 'bexioId.helper',

    // external ids (spec 1.132 D15); the kind labels are looked up per kind, scoped kinds carry a {books} placeholder
    externalIds_title:          PFX + 'externalIds.title',
    externalIds_empty:          PFX + 'externalIds.empty',
    externalIds_key:            PFX + 'externalIds.key',
    externalIds_value:          PFX + 'externalIds.value',
    externalIds_add:            PFX + 'externalIds.add',
    externalId_js:              PFX + 'externalId.js',
    externalId_bexio:           PFX + 'externalId.bexio',

    email_label:                PFX + 'email.label',
    email_placeholder:          PFX + 'email.placeholder',

    phone_label:                PFX + 'phone.label',
    phone_placeholder:          PFX + 'phone.placeholder',

    notes_label:                PFX + 'notes.label',
    notes_placeholder:          PFX + 'notes.placeholder',

    dateOfBirth_label:          PFX + 'dateOfBirth.label',
    dateOfBirth_placeholder:    PFX + 'dateOfBirth.placeholder',
    dateOfBirth_helper:         PFX + 'dateOfBirth.helper',

    dateOfDeath_label:          PFX + 'dateOfDeath.label',
    dateOfDeath_placeholder:    PFX + 'dateOfDeath.placeholder',
    dateOfDeath_helper:         PFX + 'dateOfDeath.helper',

    dateOfEntry_label:          PFX + 'dateOfEntry.label',
    dateOfEntry_placeholder:    PFX + 'dateOfEntry.placeholder',
    dateOfEntry_helper:         PFX + 'dateOfEntry.helper',

    streetName_label:           PFX + 'streetName.label',
    streetName_placeholder:     PFX + 'streetName.placeholder',
    streetName_helper:          PFX + 'streetName.helper',

    streetNumber_label:         PFX + 'streetNumber.label',
    streetNumber_placeholder:   PFX + 'streetNumber.placeholder',
    streetNumber_helper:        PFX + 'streetNumber.helper',

    countryCode_label:          PFX + 'countryCode.label',
    countryCode_placeholder:    PFX + 'countryCode.placeholder',
    countryCode_helper:         PFX + 'countryCode.helper',
    countryCode_search:         PFX + 'countryCode.search',
    countryCode_empty:         PFX + 'countryCode.empty',

    zipCode_label:              PFX + 'zipCode.label',
    zipCode_placeholder:        PFX + 'zipCode.placeholder',
    zipCode_helper:             PFX + 'zipCode.helper',

    city_label:                 PFX + 'city.label',
    city_placeholder:           PFX + 'city.placeholder',
    city_helper:                PFX + 'city.helper',

    web_label:                  PFX + 'web.label',
    web_placeholder:            PFX + 'web.placeholder',
    web_helper:                 PFX + 'web.helper',

    lookup_title:               PFX + 'lookup.title',
    lookup_empty:               PFX + 'lookup.empty',
    lookup_error:               PFX + 'lookup.error',
    lookup_attribution:         PFX + 'lookup.attribution',

    add_membership_label:       PFX + 'add.membership.label',
    add_membership_confirm:     PFX + 'add.membership.confirm',
    add_membership_conf:        PFX + 'add.membership.conf',
    add_membership_error:       PFX + 'add.membership.error',
    add_membership_helper:      PFX + 'add.membership.helper',
    add_membership_exists:      PFX + 'add.membership.exists',

    duplicate_title:            PFX + 'duplicate.title',
    duplicate_intro:            PFX + 'duplicate.intro',
    duplicate_create_new:       PFX + 'duplicate.createNew',
    duplicate_tenants:          PFX + 'duplicate.tenants',
    reconcile_title:            PFX + 'reconcile.title',
    reconcile_intro:            PFX + 'reconcile.intro',
    reconcile_keep_existing:    PFX + 'reconcile.keepExisting',
    reconcile_use_new:          PFX + 'reconcile.useNew',

    call_phone:                 PFX + 'call.phone',
    copy_email:                 PFX + 'copy.email.label',
    copy_email_conf:            PFX + 'copy.email.conf',
    copy_email_error:           PFX + 'copy.email.error',
    copy_phone:                 PFX + 'copy.phone.label',
    copy_phone_conf:            PFX + 'copy.phone.conf',
    copy_phone_error:           PFX + 'copy.phone.error',
    create:                     PFX + 'create.label',
    create_conf:                PFX + 'create.conf',
    create_error:               PFX + 'create.error',
    update:                     PFX + 'update.label',
    update_conf:                PFX + 'update.conf',
    update_error:               PFX + 'update.error',
    send_message:               PFX + 'send.message',
    send_email:                 PFX + 'send.email',
    send_video_call:            PFX + 'send.videoCall',

    // the two-level ActionSheet of the person list
    action_contact:             PFX + 'actions.contact',
    action_video_call:          PFX + 'actions.videoCall',
    action_copy:                PFX + 'actions.copy',
    action_copy_email:          PFX + 'actions.email',
    action_copy_phone:          PFX + 'actions.phone',
    action_copy_person_key:     PFX + 'actions.personKey',
    action_copy_person_key_flat: PFX + 'actions.copyPersonKey',
    action_copy_person_key_conf: PFX + 'actions.personKeyConf',
    show_postal:                PFX + 'show.postal',
    show_no_postal:             PFX + 'show.noPostal',
    show_no_location:           PFX + 'show.noLocation',
    view:                       PFX + 'view.label',
    delete:                     PFX + 'delete.label',
    delete_conf:                PFX + 'delete.conf',
    delete_confirm:             PFX + 'delete.confirm',
    delete_error:               PFX + 'delete.error',

    // user account (membership account sync, spec 2026-08-12)
    open_account:               PFX + 'account.open',
    open_account_conf:          PFX + 'account.openConf',
    close_account:              PFX + 'account.close',
    close_account_confirm:      PFX + 'account.closeConfirm',
    close_account_conf:         PFX + 'account.closeConf',
    account_error:              PFX + 'account.error',

    // gender (resolved in cat-select)
    gender_label:               PFX + 'gender.label',
    gender_helper:              PFX + 'gender.helper',

    // birthday list (2.84)
    birthdays:                  PFX + 'birthdays.title',
    birthdays_empty:            PFX + 'birthdays.empty',
    birthdays_date:             PFX + 'birthdays.date',
    birthdays_age:              PFX + 'birthdays.age',

    // privacy overview (2.83)
    privacy:                    PFX + 'privacy.title',
    privacy_empty:              PFX + 'privacy.empty',
    privacy_hint:               PFX + 'privacy.hint',
    privacy_filter_all:         PFX + 'privacy.filter.all',
    privacy_filter_changed:     PFX + 'privacy.filter.changed',
    privacy_f_usageImages:      PFX + 'privacy.field.usageImages',
    privacy_f_usageName:        PFX + 'privacy.field.usageName',
    privacy_f_usageEmail:       PFX + 'privacy.field.usageEmail',
    privacy_f_usagePhone:       PFX + 'privacy.field.usagePhone',
    privacy_f_usagePostalAddress: PFX + 'privacy.field.usagePostalAddress',
    privacy_f_usageDateOfBirth: PFX + 'privacy.field.usageDateOfBirth',
    privacy_t_public:           PFX + 'privacy.tier.public',
    privacy_t_restricted:       PFX + 'privacy.tier.restricted',
    privacy_t_protected:        PFX + 'privacy.tier.protected',
    privacy_ti_public:          PFX + 'privacy.imageTier.public',
    privacy_ti_restricted:      PFX + 'privacy.imageTier.restricted',
    privacy_ti_protected:       PFX + 'privacy.imageTier.protected',

    validation_lastNameRequired: PFX + 'validation.lastNameRequired',
    validation_validSSN:        PFX + 'validation.validSSN',

    as_title:                   '@actionsheet.title',
    name:                       '@name.label',
    select:                     '@select.label',
    ok:                         '@ok',
    cancel:                     '@cancel',
    save:                       '@save.label',
    // 1.107 chat maintenance block
    chat_blocked_title:         PFX + 'chat.blocked.title',
    chat_blocked_default:       PFX + 'chat.blocked.default',
    // «Hauptadressen prüfen» (person context menu); texts use single-brace params
    check_fav_title:            PFX + 'checkFavAddresses.title',
    check_fav_explanation:      PFX + 'checkFavAddresses.explanation',
    check_fav_detail:           PFX + 'checkFavAddresses.detail',
    check_fav_no_value:         PFX + 'checkFavAddresses.no_value',
    check_fav_to_person:        PFX + 'checkFavAddresses.to_person',
    check_fav_read_error:       PFX + 'checkFavAddresses.read_error',

    date_analysis_hint_birth:   PFX + 'dateAnalysis.hint.birth',
    date_analysis_hint_death:   PFX + 'dateAnalysis.hint.death',
    date_analysis_read_error:   PFX + 'dateAnalysis.readError',
    // Bexio contacts (Personen › Wartung, moved from AOC in spec 1.101 phase 3)
    location:                   '@location',
    bexio_title:                PFX + 'bexio.title',
    bexio_index_title:          PFX + 'bexio.index.title',
    bexio_index_content:        PFX + 'bexio.index.content',
    bexio_index_button:         PFX + 'bexio.index.button',
    bexio_index_contactFilter_label: PFX + 'bexio.index.contactFilter.label',
    bexio_index_error_credentials: PFX + 'bexio.index.error.credentials',
    bexio_index_error_fetch:    PFX + 'bexio.index.error.fetch',
    bexio_edit_person:          PFX + 'bexio.edit.person',
    bexio_edit_org:             PFX + 'bexio.edit.org',
    bexio_edit_membership:      PFX + 'bexio.edit.membership',
    bexio_filter_all:           PFX + 'bexio.filter.all',
    bexio_filter_persons:       PFX + 'bexio.filter.persons',
    bexio_filter_members:       PFX + 'bexio.filter.members',
    bexio_filter_orgs:          PFX + 'bexio.filter.orgs',
    bexio_filter_mismatch:      PFX + 'bexio.filter.mismatch',
    bexio_col_bexio_id:         PFX + 'bexio.col.bexio_id',
    bexio_col_bk_bexio_id:      PFX + 'bexio.col.bk_bexio_id',
    bexio_col_source:           PFX + 'bexio.col.source',
    bexio_col_name:             PFX + 'bexio.col.name',
    bexio_col_category:         PFX + 'bexio.col.category',
    bexio_dialog_title:         PFX + 'bexio.dialog.title',
    bexio_dialog_membership:    PFX + 'bexio.dialog.membership',
    bexio_dialog_bexio:         PFX + 'bexio.dialog.bexio',
    bexio_dialog_person:        PFX + 'bexio.dialog.person',
    bexio_dialog_org:           PFX + 'bexio.dialog.org',
    bexio_dialog_download:      PFX + 'bexio.dialog.download',
    bexio_dialog_update_bk:     PFX + 'bexio.dialog.update_bk',
    bexio_dialog_create:        PFX + 'bexio.dialog.create',
    bexio_dialog_update_bexio:  PFX + 'bexio.dialog.update_bexio',
    bexio_dialog_in_sync:       PFX + 'bexio.dialog.in_sync',
    bexio_dialog_bexio_only:    PFX + 'bexio.dialog.bexio_only',
    bexio_dialog_both_empty:    PFX + 'bexio.dialog.both_empty',
} satisfies Record<string, string>;

export type PersonI18n = { [K in keyof typeof PERSON_I18N_KEYS]: Signal<string> };
