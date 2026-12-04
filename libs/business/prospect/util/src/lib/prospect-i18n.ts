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
} satisfies Record<string, string>;

export type ProspectI18n = { [K in keyof typeof PROSPECT_I18N_KEYS]: Signal<string> };
