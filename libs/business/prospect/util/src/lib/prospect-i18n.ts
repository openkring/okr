import { Signal } from '@angular/core';

/**
 * MUST mirror the lib's physical path under `libs/` — `libs/business/prospect/util` →
 * `'@business/prospect/util.'`. A wrong prefix makes every key 404 at runtime and nothing in the
 * build or the test suite catches it.
 */
const PFX = '@business/prospect/util.';

export const PROSPECT_I18N_KEYS = {
  plural:            PFX + 'plural',
  empty:             PFX + 'empty',

  header_name:       PFX + 'header.name',
  header_segment:    PFX + 'header.segment',
  header_status:     PFX + 'header.status',
  header_partner:    PFX + 'header.partner',
  header_expires:    PFX + 'header.expires',

  status_open:       PFX + 'status.open',
  status_claimed:    PFX + 'status.claimed',
  status_converted:  PFX + 'status.converted',
  status_expired:    PFX + 'status.expired',
  status_withdrawn:  PFX + 'status.withdrawn',

  as_title:          PFX + 'as.title',
  as_revoke:         PFX + 'as.revoke',
  cancel:            PFX + 'as.cancel',

  revoke_confirm:    PFX + 'revoke.confirm',
  revoke_conf:       PFX + 'revoke.conf',
  revoke_error:      PFX + 'revoke.error',
  /** Shown after a revocation that hit an active claim — the partner bkaiser must now write to. */
  revoke_notify:     PFX + 'revoke.notify',

  stage_new:         PFX + 'stage.new',
  stage_contacted:   PFX + 'stage.contacted',
  stage_demo:        PFX + 'stage.demo',
  stage_trial:       PFX + 'stage.trial',
  stage_customer:    PFX + 'stage.customer',
  stage_lost:        PFX + 'stage.lost',

  filter_all:        PFX + 'filter.all',
  filter_due:        PFX + 'filter.due',
  filter_withdrawn:  PFX + 'filter.withdrawn',
  due_header:        PFX + 'due.header',

  as_edit:           PFX + 'as.edit',
  as_open:           PFX + 'as.open',
  as_stage:          PFX + 'as.stage',
  as_next_step:      PFX + 'as.next_step',

  stage_error:       PFX + 'error.stage',
  stage_customer_error: PFX + 'error.stage_customer',
  next_step_error:   PFX + 'error.next_step',
  timeline_error:    PFX + 'error.timeline',

  form_title_new: PFX + 'form.title_new',
  form_title_edit: PFX + 'form.title_edit',
  form_name: PFX + 'form.name',
  form_segment: PFX + 'form.segment',
  form_contact_name: PFX + 'form.contact_name',
  form_source: PFX + 'form.source',
  form_stage: PFX + 'form.stage',
  form_lost_reason: PFX + 'form.lost_reason',
  form_lost_reason_helper: PFX + 'form.lost_reason_helper',
  form_next_step: PFX + 'form.next_step',
  form_next_step_date: PFX + 'form.next_step_date',
  form_website: PFX + 'form.website',
  form_website_helper: PFX + 'form.website_helper',
  form_city: PFX + 'form.city',
  form_org_size: PFX + 'form.org_size',
  form_notes: PFX + 'form.notes',
  segment_club: PFX + 'segment.club',
  segment_alumni: PFX + 'segment.alumni',
  segment_steg: PFX + 'segment.steg',
  segment_coop: PFX + 'segment.coop',
  segment_kmu: PFX + 'segment.kmu',
  source_manual: PFX + 'source.manual',
  source_cold: PFX + 'source.cold',
  source_self_signup: PFX + 'source.self_signup',
  changeConfirmation_cancel: PFX + 'changeConfirmation.cancel',
  changeConfirmation_ok: PFX + 'changeConfirmation.ok',
  validation_lostReasonRequired: PFX + 'validation.lostReasonRequired',
  validation_nextStepDate: PFX + 'validation.nextStepDate',
  validation_website: PFX + 'validation.website',

  header_stage: PFX + 'header.stage',
  header_next_step: PFX + 'header.next_step',
  filter_segment_all: PFX + 'filter.segment_all',

  as_summarize: PFX + 'as.summarize',
  as_follow_up: PFX + 'as.follow_up',
  as_website: PFX + 'as.website',
  add: PFX + 'as.add',

  kind_title: PFX + 'agent.kind_title',
  kind_after_demo: PFX + 'agent.kind.after_demo',
  kind_after_call: PFX + 'agent.kind.after_call',
  kind_reminder: PFX + 'agent.kind.reminder',
  agent_title_summary: PFX + 'agent.title.summary',
  agent_title_follow_up: PFX + 'agent.title.follow_up',
  agent_title_website: PFX + 'agent.title.website',
  agent_loading: PFX + 'agent.loading',
  agent_accept: PFX + 'agent.accept',
  agent_discard: PFX + 'agent.discard',
  agent_open_editor: PFX + 'agent.open_editor',
  agent_no_email: PFX + 'agent.no_email',
  /** single braces: filled with `fill()`, `{n}` = requests left */
  agent_quota_left: PFX + 'agent.quota_left',
  agent_subject: PFX + 'agent.subject',
  agent_old: PFX + 'agent.old',
  agent_new: PFX + 'agent.new',
  agent_nothing_new: PFX + 'agent.nothing_new',
  agent_url_title: PFX + 'agent.url_title',
  agent_url_placeholder: PFX + 'agent.url_placeholder',
  agent_continue: PFX + 'agent.continue',
  agent_hint: PFX + 'agent.hint',
  field_email: PFX + 'agent.field.email',
  field_phone: PFX + 'agent.field.phone',

  agent_error_quota: PFX + 'error.agent_quota',
  agent_error_not_allowed: PFX + 'error.agent_not_allowed',
  agent_error_website: PFX + 'error.agent_website',
  agent_error_url: PFX + 'error.agent_url',
  agent_error_other: PFX + 'error.agent_other',
  save_error: PFX + 'error.save',
  activity_error: PFX + 'error.activity',
  contact_error: PFX + 'error.contact',

  page_contact: PFX + 'page.contact',
  page_website: PFX + 'page.website',
  page_summary: PFX + 'page.summary',
  page_summary_empty: PFX + 'page.summary_empty',
  page_next_step: PFX + 'page.next_step',
  page_next_step_empty: PFX + 'page.next_step_empty',
  page_not_found: PFX + 'page.not_found',
  page_withdrawn: PFX + 'page.withdrawn',
  record_note: PFX + 'page.record.note',
  record_call: PFX + 'page.record.call',
  record_demo: PFX + 'page.record.demo',
  record_placeholder: PFX + 'page.record.placeholder',
  record_ok: PFX + 'page.record.ok',
} satisfies Record<string, string>;

export type ProspectI18n = { [K in keyof typeof PROSPECT_I18N_KEYS]: Signal<string> };
