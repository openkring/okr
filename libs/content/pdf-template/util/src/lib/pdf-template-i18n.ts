import { Signal } from '@angular/core';
import { CONTRACT_TYPES, ContractType } from '@okr/shared-models';

const PFX = '@content/pdf-template/feature.';

export const TEMPLATE_I18N_KEYS = {
  template:         PFX + 'template',
  templates:        PFX + 'templates',
  list_title:       PFX + 'list.title',
  empty:            PFX + 'empty',
  list_kind_pdf:    PFX + 'list.kind_pdf',
  list_kind_email:  PFX + 'list.kind_email',
  list_kind_footer: PFX + 'list.kind_footer',
  kind_email_layout: PFX + 'kind.email_layout',
  kind_email_text:  PFX + 'kind.email_text',
  kind_footer:      PFX + 'kind.footer',

  archive:          PFX + 'archive.label',

  create:           PFX + 'create.label',
  create_conf:      PFX + 'create.conf',
  create_error:     PFX + 'create.error',

  delete:           PFX + 'delete.label',
  delete_confirm:   PFX + 'delete.confirm',
  delete_confirm_footer: PFX + 'delete.confirm_footer',
  /** single braces: `{names}`, filled with `fill()` */
  delete_confirm_footer_layouts: PFX + 'delete.confirm_footer_layouts',
  delete_conf:      PFX + 'delete.conf',
  delete_error:     PFX + 'delete.error',

  copy:             PFX + 'copy.label',
  copy_conf:        PFX + 'copy.conf',
  copy_error:       PFX + 'copy.error',
  copy_suffix:      PFX + 'copy.suffix',
  customize:        PFX + 'copy.customize',

  preview:          PFX + 'preview.label',
  preview_error:    PFX + 'preview.error',

  publish:          PFX + 'publish.label',
  publish_conf:     PFX + 'publish.conf',
  publish_error:    PFX + 'publish.error',

  save:             '@save.label',
  save_draft_conf:  PFX + 'save.draft.conf',
  save_draft_error: PFX + 'save.draft.error',

  update:           PFX + 'update.label',
  update_conf:      PFX + 'update.conf',
  update_error:     PFX + 'update.error',

  view:             PFX + 'view.label',
  revert:           PFX + 'revert.label',
  revert_conf:      PFX + 'revert.conf',
  revert_error:     PFX + 'revert.error',

  name:             '@name.label',
  category:   PFX + 'category.label',
  language:   PFX + 'language.label',
  status:     PFX + 'status.label',
  version:    PFX + 'version.label',
  html:       PFX + 'html.label',
  css:        PFX + 'css.label',
  
  // edit page
  edit_fallback_name:  PFX + 'edit.fallback_name',
  edit_published:      PFX + 'edit.published',
  edit_draft:          PFX + 'edit.draft',
  edit_publish:        PFX + 'edit.publish',
  tab_metadata:        PFX + 'edit.tab.metadata',
  tab_html:            PFX + 'edit.tab.html',
  tab_text:            PFX + 'edit.tab.text',
  tab_preview:         PFX + 'edit.tab.preview',
  tab_fields:          PFX + 'edit.tab.fields',
  contract_type:       '@business/contract/util.contractType.label',
  insert_field:        PFX + 'edit.insert_field',
  /** single braces: `{from}` and `{to}`, filled with `fill()` */
  rename_placeholders: PFX + 'edit.rename_placeholders',
  /** single braces: `{name}` (a list: `{names}`, line numbers: `{n}`), filled with `fill()` */
  finding_unknown:     PFX + 'edit.finding.unknown',
  finding_raw:         PFX + 'edit.finding.raw',
  finding_compile:     PFX + 'edit.finding.compile',
  finding_unused:      PFX + 'edit.finding.unused',
  finding_no_signatures: PFX + 'edit.finding.no_signatures',
  finding_line:        PFX + 'edit.finding.line',
  finding_lines:       PFX + 'edit.finding.lines',
  finding_create_field: PFX + 'edit.finding.create_field',
  publish_findings:    PFX + 'edit.publish_findings',
  publish_unchecked:   PFX + 'edit.publish_unchecked',
  publish_changed:     PFX + 'edit.publish_changed',
  publish_unused:      PFX + 'edit.publish_unused',
  publish_same_html:   PFX + 'edit.publish_same_html',
  publish_same_text:   PFX + 'edit.publish_same_text',
  publish_anyway:      PFX + 'edit.publish_anyway',
  subject_label:       PFX + 'edit.subject_label',
  publish_no_content:  PFX + 'edit.publish_no_content',
  publish_no_link:     PFX + 'edit.publish_no_link',
  publish_no_subject:  PFX + 'edit.publish_no_subject',
  publish_no_footer_content: PFX + 'edit.publish_no_footer_content',
  publish_footer_error: PFX + 'edit.publish_footer_error',
  publish_no_footer_html: PFX + 'edit.publish_no_footer_html',
  publish_no_footer_text: PFX + 'edit.publish_no_footer_text',
  publish_no_footer_chosen: PFX + 'edit.publish_no_footer_chosen',
  preview_footer_fault: PFX + 'edit.preview_footer_fault',
  preview_footer_too_long: PFX + 'edit.preview_footer_too_long',
  preview_footer_not_plain: PFX + 'edit.preview_footer_not_plain',
  preview_footer_reserved_address: PFX + 'edit.preview_footer_reserved_address',
  preview_footer_misnested: PFX + 'edit.preview_footer_misnested',
  /** single braces: `{n}`, filled with `fill()` */
  preview_footer_fault_line: PFX + 'edit.preview_footer_fault_line',
  cat_invoice:         PFX + 'edit.category.invoice',
  cat_expense:         PFX + 'edit.category.expense',
  cat_report:          PFX + 'edit.category.report',
  cat_dunning:         PFX + 'edit.category.dunning',
  cat_contract:        PFX + 'edit.category.contract',
  cat_confirmation:    PFX + 'edit.category.confirmation',
  cat_other:           PFX + 'edit.category.other',
  output_format:       PFX + 'edit.output_format',
  sample_data:         PFX + 'edit.sample_data',
  qr_slip:             PFX + 'edit.qr_slip',
  qr_slip_amount:      PFX + 'edit.qr_slip_amount',
  mail_wide:           PFX + 'edit.mail_wide',
  mail_footer:         PFX + 'edit.mail_footer',
  mail_footer_none:    PFX + 'edit.mail_footer_none',
  mail_footer_unavailable: PFX + 'edit.mail_footer_unavailable',
  /** single braces: `{slot}`, filled with `fill()`; `translateAll` would drop the placeholder's double braces */
  mail_footer_hint:    PFX + 'edit.mail_footer_hint',
  payee_org:           PFX + 'edit.payee_org',
  address_window:      PFX + 'edit.address_window',
  address_window_none: PFX + 'edit.address_window_none',
  address_window_left: PFX + 'edit.address_window_left',
  address_window_right: PFX + 'edit.address_window_right',
  html_placeholder:    PFX + 'edit.html_placeholder',
  preview_send:        PFX + 'edit.preview_send',
  preview_download:    PFX + 'edit.preview_download',
  preview_none:        PFX + 'edit.preview_none',

  // publish modal
  publish_title:       PFX + 'publish.title',
  publish_changelog:   PFX + 'publish.changelog',
  publish_changelog_ph:PFX + 'publish.changelog_placeholder',

  description:      '@description',
  as_title:         '@actionsheet.title',
  ok:               '@ok',
  cancel:           '@cancel',

} satisfies Record<string, string>;

export type TemplateI18n = { [K in keyof typeof TEMPLATE_I18N_KEYS]: Signal<string> };

/** The names of the contract types, as the contracts show them. */
export const CONTRACT_TYPE_I18N_KEYS = Object.fromEntries(
  CONTRACT_TYPES.map((type) => [type, `@business/contract/util.type.${type}`]),
) as Record<ContractType, string>;

/** Keys for DocButton (generate a document from a template). */
export const DOC_BUTTON_I18N_KEYS = {
  generate:         PFX + 'doc.generate.label',
  generate_pending: PFX + 'doc.generate.pending',
  generate_error:   PFX + 'doc.generate.error',
} satisfies Record<string, string>;

export type DocButtonI18n = { [K in keyof typeof DOC_BUTTON_I18N_KEYS]: Signal<string> };

/** Keys for PdfPreviewModal (preview / download / send a generated document). */
export const PDF_PREVIEW_I18N_KEYS = {
  title:       PFX + 'doc.preview.title',
  frame:       PFX + 'doc.preview.frame',
  unavailable: PFX + 'doc.preview.unavailable',
  empty:       PFX + 'doc.preview.empty',
  close:       PFX + 'doc.close.label',
  download:    PFX + 'doc.download.label',
  send:        PFX + 'doc.send.label',
} satisfies Record<string, string>;

export type PdfPreviewI18n = { [K in keyof typeof PDF_PREVIEW_I18N_KEYS]: Signal<string> };

/** Keys for EmailComposerModal (compose + send the generated document by email). */
export const EMAIL_COMPOSER_I18N_KEYS = {
  title:            PFX + 'composer.title',
  /** Header when no document is attached (plain / bulk mail). */
  title_plain:      PFX + 'composer.title_plain',

  to_label:         PFX + 'composer.to.label',
  to_placeholder:   PFX + 'composer.to.placeholder',
  from_label:       PFX + 'composer.from.label',
  from_placeholder: PFX + 'composer.from.placeholder',
  from_warning:     PFX + 'composer.from.warning',
  from_unknown:     PFX + 'composer.from.unknown',
  cc_label:         PFX + 'composer.cc.label',
  cc_placeholder:   PFX + 'composer.cc.placeholder',
  bcc_label:        PFX + 'composer.bcc.label',
  bcc_placeholder:  PFX + 'composer.bcc.placeholder',
  subject_label:    PFX + 'composer.subject.label',
  subject_prefix:   PFX + 'composer.subject.prefix',
  layout_label:     PFX + 'composer.layout.label',
  layout_standard:  PFX + 'composer.layout.standard',
  layout_plain:     PFX + 'composer.layout.plain',
  /** the sample text of the Vorlage thumbnails */
  layout_sample:    PFX + 'composer.layout.sample',

  attachment_add:   PFX + 'composer.attachment.add',

  segment_editor:   PFX + 'composer.segment.editor',
  segment_preview:  PFX + 'composer.segment.preview',
  segment_list:     PFX + 'composer.segment.list',
  preview_empty:    PFX + 'composer.preview.empty',
  preview_frame:    PFX + 'composer.preview.frame',
  /** The server preview could not be fetched — sending stays possible. */
  preview_error:    PFX + 'composer.preview.error',
  preview_width:      PFX + 'composer.preview.width',
  preview_raw:        PFX + 'composer.preview.raw',
  preview_mobile:     PFX + 'composer.preview.mobile',
  preview_desktop:    PFX + 'composer.preview.desktop',
  list_empty:       PFX + 'composer.list.empty',
  list_email_only:  PFX + 'composer.list.email_only',
  bcc_from_delivery: PFX + 'composer.bcc.from_delivery',
  /** single braces: `{count}`, filled with `fill()` */
  list_shared:      PFX + 'composer.list.shared',
  list_copy:        PFX + 'composer.list.copy',
  // the confirmation above 10 recipients; `confirm_message` and `confirm_addresses` use `{count}`, filled with `fill()`
  confirm_header:    PFX + 'composer.confirm.header',
  confirm_message:   PFX + 'composer.confirm.message',
  confirm_addresses: PFX + 'composer.confirm.addresses',
  confirm_cancel:    PFX + 'composer.confirm.cancel',
  list_remove:      PFX + 'composer.list.remove',
  attachment_label: PFX + 'composer.attachment.label',

  // Versand with answer links: the «Anlässe» field and its notes
  events_gone:         PFX + 'composer.events.gone',
  /** single braces: `{count}`, `{eventName}`, filled with `fill()` */
  events_reach_warning: PFX + 'composer.events.reach_warning',
  list_personal:       PFX + 'composer.list.personal',
  to_reply_label:      PFX + 'composer.to.reply_label',

  // Versand (spec 1.145): the Zustellung table and the info modal
  segment_delivery:     PFX + 'composer.segment.delivery',
  segment_post:         PFX + 'composer.segment.post',
  delivery_recipient:   PFX + 'composer.delivery.recipient',
  delivery_total:       PFX + 'composer.delivery.total',
  delivery_chat:        PFX + 'composer.delivery.chat',
  delivery_email:       PFX + 'composer.delivery.email',
  delivery_post:        PFX + 'composer.delivery.post',
  delivery_soon:        PFX + 'composer.delivery.soon',
  delivery_unreachable: PFX + 'composer.delivery.unreachable',
  delivery_hint:        PFX + 'composer.delivery.hint',
  delivery_empty:       PFX + 'composer.delivery.empty',
  delivery_error:       PFX + 'composer.delivery.error',
  delivery_split:       PFX + 'composer.delivery.split',
  delivery_households_answers: PFX + 'composer.delivery.households_answers',
  delivery_email_only:  PFX + 'composer.delivery.email_only',
  delivery_dashboard:   PFX + 'composer.delivery.dashboard',
  delivery_qr_codes:    PFX + 'composer.delivery.qr_codes',
  info_action:          PFX + 'composer.info.action',
  info_title:           PFX + 'composer.info.title',
  info_p1:              PFX + 'composer.info.p1',
  info_p2:              PFX + 'composer.info.p2',
  info_p3:              PFX + 'composer.info.p3',
  info_p4:              PFX + 'composer.info.p4',
  info_p5:              PFX + 'composer.info.p5',
  info_p6:              PFX + 'composer.info.p6',
  info_p7:              PFX + 'composer.info.p7',
  info_p8:              PFX + 'composer.info.p8',
  info_p9:              PFX + 'composer.info.p9',
  // Post (P3): the letters after sending
  letters_pending:      PFX + 'composer.letters.pending',
  letters_download:     PFX + 'composer.letters.download',
  letters_kept:         PFX + 'composer.letters.kept',
  letters_expired:      PFX + 'composer.letters.expired',
  letters_failed:       PFX + 'composer.letters.failed',
  letters_missing:      PFX + 'composer.letters.missing',
  post_skipped:         PFX + 'composer.letters.skipped',
  // a newsletter admin without a member-admin role: the Post column stays locked (spec 1.169 §5.6)
  post_newsletter_locked: PFX + 'composer.post.newsletter_locked',
  // Postversand via Pingen (spec 1.150): the Post step. `post_cost_*`, `post_abroad`, `post_missing` use single braces `{count}`/`{price}`, filled with `fill()`
  post_title: PFX + 'composer.post.title',
  post_mode_pingen: PFX + 'composer.post.mode_pingen',
  post_mode_pingen_hint: PFX + 'composer.post.mode_pingen_hint',
  post_mode_download: PFX + 'composer.post.mode_download',
  post_mode_download_hint: PFX + 'composer.post.mode_download_hint',
  post_delivery_label: PFX + 'composer.post.delivery_label',
  post_delivery_fast: PFX + 'composer.post.delivery_fast',
  post_delivery_cheap: PFX + 'composer.post.delivery_cheap',
  post_delivery_bulk: PFX + 'composer.post.delivery_bulk',
  post_spectrum_label: PFX + 'composer.post.spectrum_label',
  post_spectrum_color: PFX + 'composer.post.spectrum_color',
  post_spectrum_grayscale: PFX + 'composer.post.spectrum_grayscale',
  post_print_mode_label: PFX + 'composer.post.print_mode_label',
  post_print_mode_simplex: PFX + 'composer.post.print_mode_simplex',
  post_print_mode_duplex: PFX + 'composer.post.print_mode_duplex',
  post_cost_letters: PFX + 'composer.post.cost_letters',
  post_cost_pages: PFX + 'composer.post.cost_pages',
  post_cost_total: PFX + 'composer.post.cost_total',
  post_cost_balance: PFX + 'composer.post.cost_balance',
  post_abroad: PFX + 'composer.post.abroad',
  post_missing: PFX + 'composer.post.missing',
  post_consent: PFX + 'composer.post.consent',
  post_insufficient: PFX + 'composer.post.insufficient',
  post_topup: PFX + 'composer.post.topup',
  post_topup_admin: PFX + 'composer.post.topup_admin',
  post_save_defaults: PFX + 'composer.post.save_defaults',
  post_defaults_saved: PFX + 'composer.post.defaults_saved',
  post_defaults_failed: PFX + 'composer.post.defaults_failed',
  post_loading: PFX + 'composer.post.loading',
  post_error: PFX + 'composer.post.error',
  post_price_changed: PFX + 'composer.post.price_changed',
  post_unavailable: PFX + 'composer.post.unavailable',
  post_none: PFX + 'composer.post.none',
  post_needs_subject: PFX + 'composer.post.needs_subject',
  post_pending: PFX + 'composer.post.pending',

  send:             PFX + 'doc.send.label',
  /** The bulk-send job document could not be written — nothing was sent. */
  send_queue_error: PFX + 'composer.send.queue_error',
  revert:           PFX + 'composer.revert.label',
  copy_conf:        '@copy.conf',

  // Versand as a page of sections (spec 1.172 §7.2)
  web_version_label:  PFX + 'composer.web_version.label',
  web_version_helper: PFX + 'composer.web_version.helper',
  page_no_content:    PFX + 'composer.page.no_content',
  page_draft_error:   PFX + 'composer.page.draft_error',
  page_save_error:    PFX + 'composer.page.save_error',
  page_refused_no_content: PFX + 'composer.page.refused_no_content',
  page_refused_sent:  PFX + 'composer.page.refused_sent',
  page_refused_gone:  PFX + 'composer.page.refused_gone',
  page_refused_section: PFX + 'composer.page.refused_section',
  page_refused_block_type: PFX + 'composer.page.refused_block_type',
  page_refused_block: PFX + 'composer.page.refused_block',
  page_refused_too_large: PFX + 'composer.page.refused_too_large',
  page_refused_letter_picture: PFX + 'composer.page.refused_letter_picture',
  // the preview's width and «Testmail senden» (spec 1.176 §8.4)
  test_send:          PFX + 'composer.test.send',
  test_running:       PFX + 'composer.test.running',
  test_helper:        PFX + 'composer.test.helper',
  test_sent:          PFX + 'composer.test.sent',
  test_failed:        PFX + 'composer.test.failed',
  test_no_address:    PFX + 'composer.test.no_address',
  test_impersonated:  PFX + 'composer.test.impersonated',
  test_provider:      PFX + 'composer.test.provider',
  test_permission:    PFX + 'composer.test.permission',
  test_wait:          PFX + 'composer.test.wait',
  // the editor of blocks (spec 1.176 §8.1, §13)
  page_block_errors:  PFX + 'composer.page.block_errors',
  page_blocks_invalid: PFX + 'composer.page.blocks_invalid',
  page_editor_error:  PFX + 'composer.page.editor_error',
  page_editor_retry:  PFX + 'composer.page.editor_retry',
  /** the mail cannot be sent, but no single block has an error and it has not too many blocks */
  page_mail_invalid:  PFX + 'composer.page.mail_invalid',
  // the start step and closing with a draft (spec 1.176 §8.5)
  start_title:        PFX + 'composer.start.title',
  start_new:          PFX + 'composer.start.new',
  start_new_helper:   PFX + 'composer.start.new_helper',
  start_drafts:       PFX + 'composer.start.drafts',
  start_earlier:      PFX + 'composer.start.earlier',
  start_search:       PFX + 'composer.start.search',
  start_no_subject:   PFX + 'composer.start.no_subject',
  start_none_found:   PFX + 'composer.start.none_found',
  start_gone:         PFX + 'composer.start.gone',
  start_refused:      PFX + 'composer.start.refused',
  start_failed:       PFX + 'composer.start.failed',
  close_message:      PFX + 'composer.close.message',
  close_keep:         PFX + 'composer.close.keep',
  close_discard:      PFX + 'composer.close.discard',
  close_back:         PFX + 'composer.close.back',
  close_keep_failed:  PFX + 'composer.close.keep_failed',
  close_confirming:   PFX + 'composer.close.confirming',
} satisfies Record<string, string>;

export type EmailComposerI18n = { [K in keyof typeof EMAIL_COMPOSER_I18N_KEYS]: Signal<string> };

/**
 * Keys of messages that carry runtime parameters. They must be resolved with
 * `I18nService.translate(key, params)` — NOT via `translateAll`, which passes no params and
 * would strip the `{{ … }}` placeholders.
 */
export const EMAIL_COMPOSER_MSG_KEYS = {
  send_conf:           PFX + 'composer.send.conf',
  send_error:          PFX + 'composer.send.error',
  /** A Versand was handed to the server; params `emails`, `notices` (recipient counts). */
  send_mailing:        PFX + 'composer.send.mailing',
  attachment_toolarge: PFX + 'composer.attachment.toolarge',
} satisfies Record<string, string>;

/** Keys for the Versand overview (MailingList, MailingPage): the status of a send. */
export const MAILING_I18N_KEYS = {
  list_title:        PFX + 'mailing.list.title',
  /** the segment of the overview; the other one, «Briefe», is `SENDING_I18N_KEYS.list_title` */
  segment_overview:  PFX + 'mailing.list.segment_overview',
  empty:             PFX + 'mailing.list.empty',
  subject:           PFX + 'mailing.subject',
  no_subject:        PFX + 'mailing.no_subject',
  sender:            PFX + 'mailing.sender',
  date:              PFX + 'mailing.date',
  state:             PFX + 'mailing.state.label',
  state_pending:     PFX + 'mailing.state.pending',
  state_sent:        PFX + 'mailing.state.sent',
  state_failed:      PFX + 'mailing.state.failed',
  recipients:        PFX + 'mailing.recipients',
  emails:            PFX + 'mailing.counts.emails',
  notices:           PFX + 'mailing.counts.notices',
  pushes:            PFX + 'mailing.counts.pushes',
  letters_count:     PFX + 'mailing.counts.letters',
  not_found:         PFX + 'mailing.not_found',
  summary:           PFX + 'mailing.summary',
  error:             PFX + 'mailing.error',
  attachments:       PFX + 'mailing.attachments',
  valid_until:       PFX + 'mailing.valid_until',
  web_version:       PFX + 'mailing.web.label',
  web_on:            PFX + 'mailing.web.on',
  web_off:           PFX + 'mailing.web.off',
  web_turn_off:      PFX + 'mailing.web.turn_off',
  web_confirm:       PFX + 'mailing.web.confirm',
  web_done:          PFX + 'mailing.web.done',
  web_error:         PFX + 'mailing.web.error',
  // mail job
  // Zustellung: what «Ausstehend» means, the In-App read status, the person actions and the send log
  status_hint:       PFX + 'mailing.status.hint',
  read_read:         PFX + 'mailing.read.read',
  read_unread:       PFX + 'mailing.read.unread',
  /** single braces: `{count}`, `{total}`, filled with `fill()` */
  read_count:        PFX + 'mailing.read.count',
  read_hint:         PFX + 'mailing.read.hint',
  action_person:     PFX + 'mailing.action.person',
  action_prospect:   PFX + 'mailing.action.prospect',
  action_call:       PFX + 'mailing.action.call',
  action_email:      PFX + 'mailing.action.email',
  action_log:        PFX + 'mailing.action.log',
  action_cancel:     PFX + 'mailing.action.cancel',
  log_title:         PFX + 'mailing.log.title',
  log_hint:          PFX + 'mailing.log.hint',
  log_empty:         PFX + 'mailing.log.empty',
  log_delivery:      PFX + 'mailing.log.delivery',
  log_open:          PFX + 'mailing.log.open',
  log_click:         PFX + 'mailing.log.click',
  log_soft_bounce:   PFX + 'mailing.log.soft_bounce',
  log_bounce:        PFX + 'mailing.log.bounce',
  log_reject:        PFX + 'mailing.log.reject',
  log_suspension:    PFX + 'mailing.log.suspension',
  log_spam:          PFX + 'mailing.log.spam',
  log_unsubscribe:   PFX + 'mailing.log.unsubscribe',
  log_copy:          PFX + 'mailing.log.copy',
  log_copied:        PFX + 'mailing.log.copied',
  job_title:         PFX + 'mailing.job.title',
  job_pending:       PFX + 'mailing.job.pending',
  job_sending:       PFX + 'mailing.job.sending',
  job_sent:          PFX + 'mailing.job.sent',
  job_failed:        PFX + 'mailing.job.failed',
  job_progress:      PFX + 'mailing.job.progress',
  job_error_code:    PFX + 'mailing.job.error_code',
  job_none:          PFX + 'mailing.job.none',
  // letters
  letters_title:     PFX + 'mailing.letters.title',
  letters_pending:   PFX + 'composer.letters.pending',
  letters_download:  PFX + 'composer.letters.download',
  letters_kept:      PFX + 'composer.letters.kept',
  letters_expired:   PFX + 'composer.letters.expired',
  letters_failed:    PFX + 'mailing.letters.failed',
  letters_missing:   PFX + 'composer.letters.missing',
  letters_load_error: PFX + 'mailing.letters.load_error',
  // deliveries
  deliveries_title:  PFX + 'mailing.deliveries.title',
  deliveries_empty:  PFX + 'mailing.deliveries.empty',
  delivery_email:    PFX + 'composer.delivery.email',
  delivery_chat:     PFX + 'composer.delivery.chat',
  delivery_post:     PFX + 'composer.delivery.post',
  unknown_person:    PFX + 'mailing.deliveries.unknown_person',
  household:         PFX + 'mailing.deliveries.household',
  prospect:          PFX + 'mailing.deliveries.prospect',
  // the mail server's reports per E-Mail recipient (getMailingDeliveries)
  status_delivered:  PFX + 'mailing.status.delivered',
  status_deferred:   PFX + 'mailing.status.deferred',
  status_rejected:   PFX + 'mailing.status.rejected',
  status_spam:       PFX + 'mailing.status.spam',
  status_pending:    PFX + 'mailing.status.pending',
  status_none:       PFX + 'mailing.status.none',
  status_error:      PFX + 'mailing.status.error',
  status_refresh:    PFX + 'mailing.status.refresh',
  /** single braces: `{count}`, filled with `fill()` */
  status_unmatched:  PFX + 'mailing.status.unmatched',
  status_addresses:  PFX + 'mailing.status.addresses',
  // events
  events_title:      PFX + 'mailing.events.title',
  event_missing:     PFX + 'mailing.events.missing',
  answer_accepted:   PFX + 'mailing.answer.accepted',
  answer_waiting:    PFX + 'mailing.answer.waiting',
  answer_declined:   PFX + 'mailing.answer.declined',
  answer_open:       PFX + 'mailing.answer.open',
  answer_hint:       PFX + 'mailing.answer.hint',
  back:              PFX + 'mailing.back',
} satisfies Record<string, string>;

export type MailingI18n = { [K in keyof typeof MAILING_I18N_KEYS]: Signal<string> };

/** Keys for the letter status board (SendingList, the «Briefe» card of MailingPage; spec 1.150 §9). */
export const SENDING_I18N_KEYS = {
  list_title: PFX + 'sending.list_title',
  segment_overview: PFX + 'mailing.list.segment_overview',
  empty: PFX + 'sending.empty',
  page_empty: PFX + 'sending.page_empty',
  card_title: PFX + 'sending.card_title',
  summary_total: PFX + 'sending.summary_total',
  part_in_production: PFX + 'sending.part_in_production',
  part_sent: PFX + 'sending.part_sent',
  part_delivered: PFX + 'sending.part_delivered',
  part_problem: PFX + 'sending.part_problem',
  part_undeliverable: PFX + 'sending.part_undeliverable',
  status_all: PFX + 'sending.status_all',
  status_in_production: PFX + 'sending.status_in_production',
  status_sent: PFX + 'sending.status_sent',
  status_delivered: PFX + 'sending.status_delivered',
  status_problem: PFX + 'sending.status_problem',
  status_undeliverable: PFX + 'sending.status_undeliverable',
  period_all: PFX + 'sending.period_all',
  period_days30: PFX + 'sending.period_days30',
  period_days90: PFX + 'sending.period_days90',
  period_year: PFX + 'sending.period_year',
  period: PFX + 'sending.period',
  recipient: PFX + 'sending.recipient',
  pages: PFX + 'sending.pages',
  status: PFX + 'sending.status',
  date: PFX + 'sending.date',
  price: PFX + 'sending.price',
  unknown_recipient: PFX + 'sending.unknown_recipient',
  task_created: PFX + 'sending.task_created',
  back: PFX + 'sending.back',
} satisfies Record<string, string>;

export type SendingI18n = { [K in keyof typeof SENDING_I18N_KEYS]: Signal<string> };
