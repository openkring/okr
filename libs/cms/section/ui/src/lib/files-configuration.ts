import { Component, computed, effect, inject, input, model, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import { I18nService } from '@okr/shared-i18n';
import { CategoryListModel, FilesConfig, UserModel } from '@okr/shared-models';
import { getItemLabel } from '@okr/shared-util-core';
import { FileViewForm } from '@okr/content-document-ui';
import { DOCUMENT_I18N_KEYS, DocumentI18n, filesConfigOf, FileViewFormModel, newFileViewFormModel } from '@okr/content-document-util';

/**
 * The config of a `files` section in the section editor (spec 1.189 §3.6): the same form a saved view
 * uses («Ansicht bearbeiten»), in its `section` mode — no title, no menu. The start folder is typed
 * here ('root' = all files); a view published from a folder gets it picked from the folder list.
 */
@Component({
  selector: 'okr-files-config',
  standalone: true,
  imports: [FileViewForm],
  template: `
    <okr-file-view-form [formData]="view()" (formDataChange)="onViewChange($event)"
      [i18n]="i18n" mode="section" [currentUser]="currentUser()"
      [typeNames]="typeNames()" [typeLabels]="typeLabels()" [allTags]="allTags()"
      [readOnly]="readOnly()" />
  `,
})
export class FilesConfiguration {
  private readonly i18nService = inject(I18nService);
  // the form's strings live in the document bundle; resolved here so the section bundle does not copy them
  protected readonly i18n = this.i18nService.translateAll(DOCUMENT_I18N_KEYS) as DocumentI18n;

  public formData = model.required<FilesConfig>();
  public readonly readOnly = input(true);
  public readonly currentUser = input<UserModel | undefined>();
  public readonly categoryLists = input<CategoryListModel[]>([]);
  public readonly allTags = input('');

  protected readonly view = computed(() => newFileViewFormModel(this.formData()));
  private readonly typeCategory = computed(() => this.categoryLists().find(c => c.name === 'document_type'));
  protected readonly typeNames = computed(() => (this.typeCategory()?.items ?? []).map(item => item.name));
  protected readonly typeLabels = signal<string[]>([]);

  constructor() {
    // data-driven keys (one per category item): translated once per category
    effect(() => {
      const category = this.typeCategory();
      void Promise.all(this.typeNames().map(name => {
        const key = getItemLabel(category, name);
        return key.startsWith('@') ? firstValueFrom(this.i18nService.translate(key)) : Promise.resolve(key);
      })).then(labels => this.typeLabels.set(labels));
    });
  }

  protected onViewChange(view: FileViewFormModel): void {
    this.formData.set(filesConfigOf(view, this.formData()));
  }
}
