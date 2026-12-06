import { Signal } from '@angular/core';

const PFX = '@cms/website/feature.';
const UI = '@cms/website/ui.';

/** Keys of the website sitemap UI (spec 1.153). Values live in the feature/ui libs' de.json. */
export const WEBSITE_I18N_KEYS = {
  // node types
  type_menu:                PFX + 'type.menu',
  type_page:                PFX + 'type.page',
  type_link:                PFX + 'type.link',

  // ActionSheet actions, in their fixed order
  action_add_menu:          PFX + 'action.addMenu',
  action_add_page:          PFX + 'action.addPage',
  action_add_link:          PFX + 'action.addLink',
  action_edit:              PFX + 'action.edit',
  action_archive:           PFX + 'action.archive',
  action_edit_page:         PFX + 'action.editPage',
  action_copy_url:          PFX + 'action.copyUrl',
  action_edit_entry:        PFX + 'action.editEntry',
  action_archive_entry:     PFX + 'action.archiveEntry',
  action_view_page:         PFX + 'action.viewPage',

  // warnings, one per WebsiteWarning code
  warning_page_missing:     PFX + 'warning.pageMissing',
  warning_page_archived:    PFX + 'warning.pageArchived',
  warning_page_private:     PFX + 'warning.pagePrivate',
  warning_slug_duplicate:   PFX + 'warning.slugDuplicate',
  warning_page_duplicate:   PFX + 'warning.pageDuplicate',
  warning_link_invalid:     PFX + 'warning.linkInvalid',
  warning_home_missing:     PFX + 'warning.homeMissing',

  // move errors
  move_into_self:           PFX + 'move.intoSelf',
  move_not_menu:            PFX + 'move.notMenu',

  // sitemap page
  sitemap_title:            PFX + 'sitemap.title',
  sitemap_count:            PFX + 'sitemap.count',
  sitemap_empty:            PFX + 'sitemap.empty',
  sitemap_no_site:          PFX + 'sitemap.noSite',
  sitemap_unavailable:      PFX + 'sitemap.unavailable',
  sitemap_create_site:      PFX + 'sitemap.createSite',
  sitemap_add_top:          PFX + 'sitemap.addTop',
  sitemap_view_website:     PFX + 'sitemap.view.website',
  sitemap_view_system:      PFX + 'sitemap.view.system',
  sitemap_home:             PFX + 'sitemap.home',
  // one sitemap page for app and website (spec 1.185 §6)
  sitemap_target_app:       PFX + 'sitemap.target.app',
  sitemap_target_web:       PFX + 'sitemap.target.web',
  sitemap_web_only:         PFX + 'sitemap.webOnly',
  sitemap_open_all:         PFX + 'sitemap.openAll',
  sitemap_close_all:        PFX + 'sitemap.closeAll',
  sitemap_help_title:       PFX + 'sitemap.help.title',
  sitemap_help_intro:       PFX + 'sitemap.help.intro',
  sitemap_help_tree_title:  PFX + 'sitemap.help.treeTitle',
  sitemap_help_tree:        PFX + 'sitemap.help.tree',
  sitemap_help_detail_title: PFX + 'sitemap.help.detailTitle',
  sitemap_help_detail:      PFX + 'sitemap.help.detail',
  sitemap_help_move_title:  PFX + 'sitemap.help.moveTitle',
  sitemap_help_move:        PFX + 'sitemap.help.move',
  sitemap_help_move_into:   PFX + 'sitemap.help.moveInto',
  sitemap_help_move_catalogue: PFX + 'sitemap.help.moveCatalogue',
  sitemap_help_publish_title: PFX + 'sitemap.help.publishTitle',
  sitemap_help_publish:     PFX + 'sitemap.help.publish',
  // detail view of the selected sitemap entry (spec 1.201 §6)
  detail_empty:             PFX + 'detail.empty',
  detail_type_menu:         PFX + 'detail.type.menu',
  detail_type_sub:          PFX + 'detail.type.sub',
  detail_type_navigate:     PFX + 'detail.type.navigate',
  detail_type_browse:       PFX + 'detail.type.browse',
  detail_type_action:       PFX + 'detail.type.action',
  detail_type_divider:      PFX + 'detail.type.divider',
  detail_own_catalogue:     PFX + 'detail.ownership.catalogue',
  detail_own_forked:        PFX + 'detail.ownership.forked',
  detail_url:               PFX + 'detail.url',
  detail_visible_for:       PFX + 'detail.visibleFor',
  detail_blocks:            PFX + 'detail.blocks',
  detail_children_one:      PFX + 'detail.childrenOne',
  detail_children:          PFX + 'detail.children',
  detail_page:              PFX + 'detail.page',
  detail_page_missing:      PFX + 'detail.pageMissing',
  detail_sections:          PFX + 'detail.sections',
  detail_no_sections:       PFX + 'detail.noSections',
  detail_context_menu:      PFX + 'detail.contextMenu',
  detail_drafts:            PFX + 'detail.drafts',
  as_title:                 PFX + 'actionSheet.title',
  ok:                       PFX + 'ok',
  cancel:                   PFX + 'cancel',
  url_copied:               PFX + 'urlCopied',
  page_not_found:           PFX + 'pageNotFound',
  page_in_tree:             PFX + 'pageInTree',
  slug_taken:               PFX + 'slugTaken',

  // «Seite hinzufügen»
  add_page_title:           PFX + 'addPage.title',
  add_page_new:             PFX + 'addPage.new',
  add_page_existing:        PFX + 'addPage.existing',
  add_page_name:            PFX + 'addPage.name',
  add_page_name_ph:         PFX + 'addPage.namePlaceholder',
  add_page_public_confirm:  PFX + 'addPage.publicConfirm',
  picker_title:             PFX + 'picker.title',
  picker_empty:             PFX + 'picker.empty',

  // «Verschieben nach…»

  // «Archivieren»
  archive_confirm:          PFX + 'archive.confirm',
  archive_confirm_menu:     PFX + 'archive.confirmMenu',
  archive_confirm_page:     PFX + 'archive.confirmPage',

  // node edit modal + form (ui lib)
  edit_title_menu:          UI + 'edit.title.menu',
  edit_title_page:          UI + 'edit.title.page',
  edit_title_link:          UI + 'edit.title.link',
  new_title_menu:           UI + 'new.title.menu',
  new_title_link:           UI + 'new.title.link',
  save:                     UI + 'save',
  discard:                  UI + 'discard',
  label_label:              UI + 'field.label.label',
  label_placeholder:        UI + 'field.label.placeholder',
  label_helper:             UI + 'field.label.helper',
  slug_label:               UI + 'field.slug.label',
  slug_placeholder:         UI + 'field.slug.placeholder',
  slug_helper:              UI + 'field.slug.helper',
  slug_rename_hint:         UI + 'field.slug.renameHint',
  url_label:                UI + 'field.url.label',
  url_placeholder:          UI + 'field.url.placeholder',
  url_helper:               UI + 'field.url.helper',
  url_menu_helper:          UI + 'field.url.menuHelper',
  style_label:              UI + 'field.style.label',
  style_helper:             UI + 'field.style.helper',

  // tree row (ui lib)
  row_archived:             UI + 'row.archived',
  row_drafts_one:           UI + 'row.draftsOne',
  row_drafts:               UI + 'row.drafts',

  // publish + rollback
  publish_button:           PFX + 'publish.button',
  publish_done:             PFX + 'publish.done',
  publish_failed:           PFX + 'publish.failed',
  publish_problems_title:   PFX + 'publish.problemsTitle',
  publish_more:             PFX + 'publish.more',
  publish_last:             PFX + 'publish.lastPublished',
  publish_last_by:          PFX + 'publish.lastPublishedBy',
  publish_never:            PFX + 'publish.never',
  rollback_action:          PFX + 'rollback.action',
  rollback_confirm:         PFX + 'rollback.confirm',
  rollback_done:            PFX + 'rollback.done',
  rollback_failed:          PFX + 'rollback.failed',
  rollback_none:            PFX + 'rollback.none',

  // publish problems, one per PublishProblemCode
  problem_pageMissing:           PFX + 'problem.pageMissing',
  problem_pageArchived:          PFX + 'problem.pageArchived',
  problem_pagePrivate:           PFX + 'problem.pagePrivate',
  problem_slugDuplicate:         PFX + 'problem.slugDuplicate',
  problem_pageDuplicate:         PFX + 'problem.pageDuplicate',
  problem_linkInvalid:           PFX + 'problem.linkInvalid',
  problem_homeMissing:           PFX + 'problem.homeMissing',
  problem_templateMissing:       PFX + 'problem.templateMissing',
  problem_noBaseRelease:         PFX + 'problem.noBaseRelease',
  problem_renderFailed:          PFX + 'problem.renderFailed',
  problem_domainMissing:         PFX + 'problem.domainMissing',
  problem_alreadyRunning:        PFX + 'problem.alreadyRunning',
  problem_hostingSiteInvalid:    PFX + 'problem.hostingSiteInvalid',

  // form validation
  validation_labelRequired: PFX + 'validation.labelRequired',
  validation_labelTooLong:  PFX + 'validation.labelTooLong',
  validation_slugRequired:  PFX + 'validation.slugRequired',
  validation_slugPattern:   PFX + 'validation.slugPattern',
  validation_urlRequired:   PFX + 'validation.urlRequired',
  validation_urlPrefix:     PFX + 'validation.urlPrefix',
} satisfies Record<string, string>;

export type WebsiteI18n = { [K in keyof typeof WEBSITE_I18N_KEYS]: Signal<string> };
