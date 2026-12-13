import { Signal } from '@angular/core';

const PFX = '@project/task/feature.';

export const TASK_I18N_KEYS = {
  task:                           PFX + 'task',
  tasks:                          PFX + 'tasks',
  desc:                           PFX + 'desc',
  empty:                          PFX + 'empty',
  empty_my:                       PFX + 'empty-my',
  archived_count:                 PFX + 'archived_count',

  shareGroupLabel:                PFX + 'shareGroup.label',
  shareGroupNone:                 PFX + 'shareGroup.none',
  shareGroupSelect:               PFX + 'shareGroup.select',
  shareGroupClear:                PFX + 'shareGroup.clear',

  project_label:                  PFX + 'project.label',

  quick_entry_label:              PFX + 'taskQuickEntry.label',
  quick_entry_placeholder:        PFX + 'taskQuickEntry.placeholder',
  quick_entry_helper:             PFX + 'taskQuickEntry.helper',

  create:                         PFX + 'create.label',
  create_conf:                    PFX + 'create.conf',
  create_error:                   PFX + 'create.error',

  delete:                         PFX + 'delete.label',
  delete_confirm:                 PFX + 'delete.confirm',
  delete_conf:                    PFX + 'delete.conf',
  delete_error:                   PFX + 'delete.error',

  update:                         PFX + 'update.label',
  update_conf:                    PFX + 'update.conf',
  update_error:                   PFX + 'update.error',

  restore:                        PFX + 'restore.label',

  view:                           PFX + 'view.label',

  form_advanced_label:            PFX + 'form.advanced.label',

  // back-link to the record a workflow task was opened for (relatedKey)
  related_label:                  PFX + 'related.label',
  related_person:                 PFX + 'related.person',
  related_group:                  PFX + 'related.group',
  related_user:                   PFX + 'related.user',
  related_meeting:                PFX + 'related.meeting',
  related_trip:                   PFX + 'related.trip',
  related_bill:                   PFX + 'related.bill',
  related_billDigest:             PFX + 'related.billDigest',
  related_course:                 PFX + 'related.course',

  done:                           PFX + 'done',
  as_title:                       '@actionsheet.title',
  cancel:                         '@cancel',
  ok:                             '@ok',
  save:                           '@save.label',

  list_header_name:               PFX + 'list.header.name',
  list_header_dueDate:            PFX + 'list.header.dueDate',
  list_header_assignee:           PFX + 'list.header.assignee',
  list_header_state:              PFX + 'list.header.state',

  okey_label:                      PFX + 'okey.label',
  okey_placeholder:                PFX + 'okey.placeholder',
  okey_helper:                     PFX + 'okey.helper',

  name_label:                      PFX + 'name.label',
  name_placeholder:                PFX + 'name.placeholder',
  name_helper:                     PFX + 'name.helper',

  notes_label:                     PFX + 'notes.label',
  notes_placeholder:               PFX + 'notes.placeholder',

  dueDate_label:                   PFX + 'dueDate.label',
  dueDate_placeholder:             PFX + 'dueDate.placeholder',
  dueDate_helper:                  PFX + 'dueDate.helper',
  dueDate_error:                  PFX + 'dueDate.error',
  
  completionDate_label:            PFX + 'completionDate.label',
  completionDate_placeholder:      PFX + 'completionDate.placeholder',
  completionDate_helper:           PFX + 'completionDate.helper',
  completionDate_error:           PFX + 'completionDate.error',

  // task_state: explicit
  state_label:                     PFX + 'task_state.label',
  state_all:                       PFX + 'task_state.all.label',

  // board (Kanban)
  board_empty_column:              PFX + 'board.emptyColumn',
  board_no_states:                 PFX + 'board.noStates',

  priority:                        PFX + 'priority.label',
  importance:                      PFX + 'importance.label',

  assignee:                        PFX + 'assignee.label',
  assignee_description:            PFX + 'assignee.description',

  author:                          PFX + 'author.label',
  author_description:              PFX + 'author.description',
  
  scope:                           PFX + 'scope.label',
  scope_description:               PFX + 'scope.description',

  validations_taskModelType:       PFX + 'validations.taskModelType',
  // Vest messages for taskSettingsValidations — used AS the test message (not just a label),
  // so ErrorNote's '@'-prefixed branch resolves them via the lazy-loaded scope.
  validations_taskArchiveDaysRange:    PFX + 'validations.taskArchiveDaysRange',
  validations_taskArchiveDaysInteger:  PFX + 'validations.taskArchiveDaysInteger',

  // settings modal (spec 1.72 §8.2/§9) — the AppConfig field `taskArchiveDays`, admin-only
  settings_title:                       PFX + 'settings.title',
  settings_taskArchiveDays_label:       PFX + 'settings.taskArchiveDays.label',
  settings_taskArchiveDays_helper:      PFX + 'settings.taskArchiveDays.helper',

  // the applicant card of an Anmeldung task (form submission into `applications`)
  application_title:                    PFX + 'application.title',
  application_born:                     PFX + 'application.born',
  application_kind_youth:               PFX + 'application.kind.youth',
  application_kind_adult:               PFX + 'application.kind.adult',
  application_kind_transfer:            PFX + 'application.kind.transfer',
  application_parent:                   PFX + 'application.parent',
  application_mail:                     PFX + 'application.mail.label',
  application_mail_subject:             PFX + 'application.mail.subject',
  application_mail_body:                PFX + 'application.mail.body',
  application_call:                     PFX + 'application.call',
  application_edit:                     PFX + 'application.edit.label',
  application_edit_not_found:           PFX + 'application.edit.notFound',
  application_edit_error:               PFX + 'application.edit.error',

  // «Aufgabe delegieren»: hand the task over to another person, with a short note
  delegate:                             PFX + 'delegate.label',
  delegate_title:                       PFX + 'delegate.title',
  delegate_save:                        PFX + 'delegate.save',
  delegate_assignee:                    PFX + 'delegate.assignee.label',
  delegate_assignee_description:        PFX + 'delegate.assignee.description',
  delegate_select:                      PFX + 'delegate.assignee.select',
  delegate_note_label:                  PFX + 'delegate.note.label',
  delegate_note_placeholder:            PFX + 'delegate.note.placeholder',
  delegate_note_default:                PFX + 'delegate.note.default',
  delegate_conf:                        PFX + 'delegate.conf',
  delegate_error:                       PFX + 'delegate.error',

} satisfies Record<string, string>;

export type TaskI18n = { [K in keyof typeof TASK_I18N_KEYS]: Signal<string> };
