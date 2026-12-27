import { Signal } from '@angular/core';
import { CONTRACT_STATES, CONTRACT_TYPES } from '@okr/shared-models';

import {
  SUBSCRIPTION_BILLING_CYCLES, SUBSCRIPTION_COST_SOURCES, SUBSCRIPTION_SEGMENTS,
  CONFIDENTIALITY_LEVELS, LOAN_DIRECTIONS, NOTICE_ANCHORS, NOTICE_UNITS, PARTY_ROLES, REPAYMENT_KINDS,
} from './contract-options';
import { SIGNATURE_PROBLEMS } from './contract-signature.util';
import { WIZARD_PROBLEMS } from './contract-wizard-request.util';
import { WIZARD_STEPS } from './contract-wizard.util';
import { CONTRACT_DOC_STATES, CONTRACT_DOCUMENT_ROLES, DEADLINE_KINDS } from './contract-dossier.util';

/** MUST mirror the lib's physical path under `libs/` (libs/business/contract/util). */
export const PFX = '@business/contract/util.';

/** `{ type_loan: PFX + 'type.loan', … }` for a catalogue of ids — one label key per select option. */
function optionKeys<P extends string, T extends string>(prefix: P, ids: readonly T[], path: string = prefix) {
  return Object.fromEntries(ids.map((id) => [`${prefix}_${id}`, `${PFX}${path}.${id}`])) as { [K in T as `${P}_${K}`]: string };
}

export const CONTRACT_I18N_KEYS = {
  plural: PFX + 'plural', add: PFX + 'add', edit: PFX + 'edit', myPlural: PFX + 'myPlural',
  view: PFX + 'view', cancel: PFX + 'cancel', save: PFX + 'save', select: PFX + 'select',
  create_conf: PFX + 'create.conf', create_error: PFX + 'create.error',
  update_conf: PFX + 'update.conf', update_error: PFX + 'update.error',
  archive_confirm: PFX + 'archive.confirm', archive_blocked: PFX + 'archive.blocked', notice_title: PFX + 'notice.title',
  summarize: PFX + 'summarize', summarizeError: PFX + 'summarizeError',
  dossier: PFX + 'dossier', deadlines: PFX + 'deadlines',
  upload: PFX + 'upload', priorVersions: PFX + 'priorVersions',
  version_new: PFX + 'version.new', version_number: PFX + 'version.number', version_uploaded: PFX + 'version.uploaded', version_sent: PFX + 'version.sent',
  version_templateGone: PFX + 'version.templateGone', version_failed: PFX + 'version.failed', version_retry: PFX + 'wizard.retry',
  sign_send: PFX + 'sign.send', sign_sent: PFX + 'sign.sent', sign_preparing: PFX + 'sign.preparing', sign_sending: PFX + 'sign.sending',
  sign_intro: PFX + 'sign.intro', sign_document: PFX + 'sign.document', sign_confirm: PFX + 'sign.confirm',
  sign_ours: PFX + 'wizard.signersOurs.label', sign_theirs: PFX + 'wizard.signersTheirs.label',
  sign_title: PFX + 'sign.title', sign_notFiled: PFX + 'sign.notFiled', sign_stillOpen: PFX + 'sign.stillOpen',
  sign_stateUnknown: PFX + 'sign.stateUnknown', sign_fileGone: PFX + 'sign.fileGone',
  sign_check: PFX + 'sign.check', sign_withdraw: PFX + 'sign.withdraw', sign_withdrawAsk: PFX + 'sign.withdrawAsk', sign_retry: PFX + 'sign.retry',
  sign_checking: PFX + 'sign.checking', sign_withdrawing: PFX + 'sign.withdrawing', sign_filing: PFX + 'sign.filing',
  sign_rejected: PFX + 'sign.rejected', sign_withdrawn: PFX + 'sign.withdrawn', sign_failed: PFX + 'sign.failed',
  ...optionKeys('sign_error', SIGNATURE_PROBLEMS, 'sign.error'),
  empty: PFX + 'empty', loadFailed: PFX + 'loadFailed',

  // list + detail page
  as_title: PFX + 'as.title', as_archive: PFX + 'as.archive', filter_dueSoon: PFX + 'filter.dueSoon',
  loanTotals: PFX + 'loanTotals', notFound: PFX + 'notFound',
  price_column: PFX + 'priceColumn', price_once: PFX + 'subscription.billingCycle.once',

  // form sections
  section_general: PFX + 'section.general', section_parties: PFX + 'section.parties',
  section_term: PFX + 'section.term', section_loan: PFX + 'section.loan', section_subscription: PFX + 'section.subscription', section_abstract: PFX + 'section.abstract',

  // field labels
  name_label: PFX + 'name.label', name_placeholder: PFX + 'name.placeholder',
  contractType_label: PFX + 'contractType.label', contractNumber_label: PFX + 'contractNumber.label',
  state_label: PFX + 'state.label', confidentiality_label: PFX + 'confidentiality.label',
  responsible_label: PFX + 'responsible.label', responsible_note: PFX + 'responsible.note',
  parties_addPerson: PFX + 'parties.addPerson', parties_addOrg: PFX + 'parties.addOrg',
  parties_role: PFX + 'parties.role', parties_remove: PFX + 'parties.remove',
  signingDate_label: PFX + 'signingDate.label', startDate_label: PFX + 'startDate.label',
  endDate_label: PFX + 'endDate.label', endDate_helper: PFX + 'endDate.helper',
  autoRenewMonths_label: PFX + 'autoRenewMonths.label', autoRenewMonths_helper: PFX + 'autoRenewMonths.helper',
  noticeOurs_label: PFX + 'noticeOurs.label', noticeTheirs_label: PFX + 'noticeTheirs.label',
  noticeUnit_label: PFX + 'noticeUnit.label', noticeTo_label: PFX + 'noticeTo.label',
  reminderLeadDays_label: PFX + 'reminderLeadDays.label', reminderLeadDays_helper: PFX + 'reminderLeadDays.helper',
  loan_direction_label: PFX + 'loan.direction.label', loan_principal_label: PFX + 'loan.principal.label',
  loan_interestRate_label: PFX + 'loan.interestRate.label', loan_rateFixedUntil_label: PFX + 'loan.rateFixedUntil.label',
  loan_repayment_label: PFX + 'loan.repayment.label', loan_repaymentAmount_label: PFX + 'loan.repaymentAmount.label',
  loan_repaymentIntervalMonths_label: PFX + 'loan.repaymentIntervalMonths.label',
  loan_maturityDate_label: PFX + 'loan.maturityDate.label', loan_accountNo_label: PFX + 'loan.accountNo.label',
  loan_collateral_label: PFX + 'loan.collateral.label', loan_outstanding_label: PFX + 'loan.outstanding.label',
  loan_outstandingAsOf_label: PFX + 'loan.outstandingAsOf.label',
  subscription_plan_label: PFX + 'subscription.plan.label', subscription_price_label: PFX + 'subscription.price.label',
  subscription_currency_label: PFX + 'subscription.currency.label',
  subscription_segment_label: PFX + 'subscription.segment.label', subscription_costSource_label: PFX + 'subscription.costSource.label',
  subscription_billingCycle_label: PFX + 'subscription.billingCycle.label',
  subscription_sourceAccountId_label: PFX + 'subscription.sourceAccountId.label',
  subscription_billingUrl_label: PFX + 'subscription.billingUrl.label',
  subscription_processor_label: PFX + 'subscription.processor.label', subscription_processor_none: PFX + 'subscription.processor.none',
  subscription_dpaUrl_label: PFX + 'subscription.dpaUrl.label',
  abstract_label: PFX + 'abstract.label', abstract_helper: PFX + 'abstract.helper', abstract_ai: PFX + 'abstract.ai',
  notes_label: PFX + 'notes.label', notes_placeholder: PFX + 'notes.placeholder',

  // notice modal
  notice_date: PFX + 'notice.date', notice_by: PFX + 'notice.by', notice_byUs: PFX + 'notice.byUs',
  notice_byThem: PFX + 'notice.byThem', notice_effectiveEnd: PFX + 'notice.effectiveEnd',

  // dossier (file list + upload modal)
  file_empty: PFX + 'file.empty', file_signError: PFX + 'file.signError', file_uploading: PFX + 'file.uploading',
  file_uploadError: PFX + 'file.uploadError', file_priorReplaced: PFX + 'file.priorReplaced', file_open: PFX + 'file.open',
  file_role_label: PFX + 'file.role.label', file_docState_label: PFX + 'file.docState.label',
  file_title_label: PFX + 'file.title.label', file_title_placeholder: PFX + 'file.title.placeholder',
  file_title_helper: PFX + 'file.title.helper', file_prior_label: PFX + 'file.prior.label',
  file_prior_none: PFX + 'file.prior.none', file_pick_label: PFX + 'file.pick.label', file_pick_helper: PFX + 'file.pick.helper',
  file_shared_chip: PFX + 'file.shared.chip', file_shared_share: PFX + 'file.shared.share',
  file_shared_unshare: PFX + 'file.shared.unshare', file_shared_blocked: PFX + 'file.shared.blocked',
  file_shared_error: PFX + 'file.shared.error',

  // deadline panel
  deadline_next: PFX + 'deadline.next', deadline_none: PFX + 'deadline.none', deadline_notSet: PFX + 'deadline.notSet',
  deadline_earliestTermination: PFX + 'deadline.earliestTermination', deadline_remindersSent: PFX + 'deadline.remindersSent',
  deadline_reminder: PFX + 'deadline.reminder',

  // select option labels
  ...optionKeys('role', CONTRACT_DOCUMENT_ROLES),
  ...optionKeys('docState', CONTRACT_DOC_STATES),
  ...optionKeys('deadlineKind', DEADLINE_KINDS),
  ...optionKeys('type', CONTRACT_TYPES),
  ...optionKeys('state', CONTRACT_STATES),
  ...optionKeys('confidentiality', CONFIDENTIALITY_LEVELS),
  ...optionKeys('partyRole', PARTY_ROLES),
  ...optionKeys('unit', NOTICE_UNITS),
  ...optionKeys('noticeTo', NOTICE_ANCHORS),
  ...optionKeys('direction', LOAN_DIRECTIONS, 'loan.direction'),
  ...optionKeys('segment', SUBSCRIPTION_SEGMENTS, 'subscription.segment'),
  ...optionKeys('costSource', SUBSCRIPTION_COST_SOURCES, 'subscription.costSource'),
  ...optionKeys('billingCycle', SUBSCRIPTION_BILLING_CYCLES, 'subscription.billingCycle'),
  ...optionKeys('repayment', REPAYMENT_KINDS, 'loan.repayment'),
} as const;

export type ContractI18n = { [K in keyof typeof CONTRACT_I18N_KEYS]: Signal<string> };

/** The texts of the contract wizard (spec 1.246). Apart, so that only its page loads them. */
export const CONTRACT_WIZARD_I18N_KEYS = {
  wizard_title: PFX + 'wizard.title', wizard_progress: PFX + 'wizard.progress',
  wizard_back: PFX + 'wizard.back', wizard_next: PFX + 'wizard.next', wizard_save: PFX + 'wizard.save',
  wizard_saving: PFX + 'wizard.saving', wizard_saved: PFX + 'wizard.saved', wizard_leave: PFX + 'wizard.leave', wizard_leaveSaving: PFX + 'wizard.leaveSaving',
  wizard_missing: PFX + 'wizard.missing', wizard_tooLong: PFX + 'wizard.tooLong', wizard_retry: PFX + 'wizard.retry',
  wizard_openContract: PFX + 'wizard.openContract',
  wizard_newVersion_saved: PFX + 'wizard.newVersion.saved', wizard_newVersion_leaveSaving: PFX + 'wizard.newVersion.leaveSaving',
  wizard_newVersion_uploadedNewer: PFX + 'wizard.newVersion.uploadedNewer', wizard_newVersion_templateChanged: PFX + 'wizard.newVersion.templateChanged',
  wizard_newVersion_templateOutdated: PFX + 'wizard.newVersion.templateOutdated', wizard_newVersion_mismatch: PFX + 'wizard.newVersion.mismatch',
  wizard_newVersion_noAccount: PFX + 'wizard.newVersion.noAccount', wizard_newVersion_partiesChanged: PFX + 'wizard.newVersion.partiesChanged',
  wizard_newVersion_noFile: PFX + 'wizard.newVersion.noFile', wizard_newVersion_notFound: PFX + 'wizard.newVersion.notFound',
  wizard_newVersion_failed: PFX + 'wizard.newVersion.failed', wizard_newVersion_contracts: PFX + 'wizard.newVersion.contracts',
  wizard_download_pdf: PFX + 'wizard.download.pdf', wizard_download_docx: PFX + 'wizard.download.docx',
  wizard_download_running: PFX + 'wizard.download.running', wizard_download_wordNote: PFX + 'wizard.download.wordNote',
  wizard_download_missingEmail: PFX + 'wizard.download.missingEmail', wizard_download_ready: PFX + 'wizard.download.ready',
  wizard_template_chosen: PFX + 'wizard.template.chosen', wizard_template_failed: PFX + 'wizard.template.failed',
  wizard_template_none: PFX + 'wizard.template.none', wizard_template_manage: PFX + 'wizard.template.manage',
  wizard_recipient_label: PFX + 'wizard.recipient.label', wizard_recipient_note: PFX + 'wizard.recipient.note',
  wizard_contact_label: PFX + 'wizard.contact.label', wizard_contact_note: PFX + 'wizard.contact.note',
  wizard_sender_label: PFX + 'wizard.sender.label', wizard_sender_note: PFX + 'wizard.sender.note',
  wizard_signersTheirs_label: PFX + 'wizard.signersTheirs.label', wizard_signersOurs_label: PFX + 'wizard.signersOurs.label',
  wizard_signer_add: PFX + 'wizard.signer.add', wizard_signer_remove: PFX + 'wizard.signer.remove', wizard_signer_max: PFX + 'wizard.signer.max',
  wizard_answers_title: PFX + 'wizard.answers.title',
  wizard_preview_loading: PFX + 'wizard.preview.loading', wizard_preview_frame: PFX + 'wizard.preview.frame',
  wizard_preview_missingAddress: PFX + 'wizard.preview.missingAddress', wizard_preview_access: PFX + 'wizard.preview.access',
  wizard_error_check: PFX + 'wizard.error.check',
  ...optionKeys('wizard_step', WIZARD_STEPS, 'wizard.step'),
  ...optionKeys('wizard_error', WIZARD_PROBLEMS, 'wizard.error'),
} as const;

export type ContractWizardI18n = ContractI18n & { [K in keyof typeof CONTRACT_WIZARD_I18N_KEYS]: Signal<string> };
