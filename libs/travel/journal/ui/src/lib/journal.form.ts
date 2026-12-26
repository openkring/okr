import { Component, computed, effect, input, linkedSignal, model, output, resource } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonCol, IonGrid, IonRow } from '@ionic/angular';

import { AnyCharacterMask } from '@okr/shared-config';
import { Checkbox, CheckboxI18n, ErrorNote, StringList, StringSelect, StringSelectI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean, fill } from '@okr/shared-util-core';
import {
  editGuestPages, FooterChoice, footerSelectOptions, guestPageLabels, GuestPageProblem, JOURNAL_I18N_KEYS, JOURNAL_LABEL_MAX, JOURNAL_SUBTITLE_MAX,
  JOURNAL_TITLE_MAX, JournalFormModel, JournalI18n, journalValidations,
} from '@okr/travel-journal-util';

import { BookCoverChoice } from './journal-book-settings.form';

/** the cap of a pasted page address; only its path is stored */
const PAGE_ADDRESS_MAX = 500;

/**
 * «Reisetagebuch ändern» (spec 1.154): title, subtitle, cover photo with its caption, the last-page text and, for the
 * guests (spec 1.243), footer, pages and album. The parent modal saves.
 */
@Component({
  selector: 'okr-journal-form',
  standalone: true,
  imports: [TextInput, ErrorNote, StringSelect, StringList, Checkbox, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonGrid, IonRow, IonCol],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px;} }
    .covers { display: grid; grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); gap: 6px; padding: 8px 16px 16px; }
    .cover { aspect-ratio: 3 / 2; border-radius: 6px; overflow: hidden; border: 2px solid transparent; background: var(--ion-color-light);
      cursor: pointer; padding: 0; display: flex; align-items: center; justify-content: center; font-size: 0.75rem; color: var(--ion-color-medium); }
    .cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .cover.selected { border-color: var(--ion-color-tertiary); }
  `],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12">
                  <okr-text-input [i18n]="titleI18n()" [value]="title()" (valueChange)="onFieldChange('title', $event)"
                    [autofocus]="true" [maxLength]="titleMax" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="titleErrors()" />
                </ion-col>
                <ion-col size="12">
                  <okr-text-input [i18n]="subTitleI18n()" [value]="subTitle()" (valueChange)="onFieldChange('subTitle', $event)"
                    [maxLength]="subTitleMax" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="subTitleErrors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>

        <ion-card>
          <ion-card-header><ion-card-title>{{ i18n().edit_cover() }}</ion-card-title></ion-card-header>
          <ion-card-content class="ion-no-padding">
            <div class="covers">
              <button type="button" class="cover" [class.selected]="coverImageKey() === ''" [disabled]="isReadOnly()"
                [attr.aria-label]="i18n().edit_cover_auto()" [attr.aria-pressed]="coverImageKey() === ''" (click)="onFieldChange('coverImageKey', '')">{{ i18n().edit_cover_auto() }}</button>
              @for (c of covers(); track c.key; let i = $index) {
                <button type="button" class="cover" [class.selected]="coverImageKey() === c.key" [disabled]="isReadOnly()"
                  [attr.aria-label]="coverName(i + 1)" [attr.aria-pressed]="coverImageKey() === c.key" (click)="onFieldChange('coverImageKey', c.key)">
                  @if (c.url) { <img [src]="c.url" alt="" loading="lazy" /> }
                </button>
              }
            </div>
            <ion-grid>
              <ion-row>
                <ion-col size="12">
                  <okr-text-input [i18n]="coverLabelI18n()" [value]="coverLabel()" (valueChange)="onFieldChange('coverLabel', $event)"
                    [maxLength]="labelMax" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="coverLabelErrors()" />
                </ion-col>
                <ion-col size="12">
                  <okr-text-input [i18n]="lastPageLabelI18n()" [value]="lastPageLabel()" (valueChange)="onFieldChange('lastPageLabel', $event)"
                    [maxLength]="labelMax" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="lastPageLabelErrors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>

        <ion-card>
          <ion-card-content class="ion-no-padding">
            <okr-string-select [i18n]="footerI18n()" [selectedString]="footerKey()" (selectedStringChange)="onFieldChange('footerKey', $event)"
              [stringList]="footerOptions().keys" [labels]="footerOptions().labels" [readOnly]="isReadOnly()" />
            <okr-error-note [errors]="footerKeyErrors()" />
          </ion-card-content>
        </ion-card>

        <okr-strings [strings]="guestPageUrls()" (stringsChange)="onPagesChange($event)" (ionInput)="onPageTyping()" [title]="i18n().edit_pages_label()"
          [add]="i18n().edit_pages_add()" [description]="i18n().edit_pages_helper()" [labels]="pageLabels()" placeholder=""
          [mask]="anyCharMask" [maxLength]="pageAddressMax" [lowercase]="false" [readOnly]="isReadOnly()" />
        <okr-error-note [errors]="guestPageErrors()" />

        <ion-card>
          <ion-card-content class="ion-no-padding">
            <okr-checkbox [toggle]="true" [i18n]="albumI18n()" [checked]="showAlbum()" (checkedChange)="onFieldChange('showAlbum', $event)"
              [readOnly]="isReadOnly()" />
            <okr-error-note [errors]="showAlbumErrors()" />
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class JournalForm {
  // inputs
  public readonly i18n = input.required<JournalI18n>();
  public formData = model.required<JournalFormModel>();
  public readonly covers = input<BookCoverChoice[]>([]);
  public readonly footers = input<FooterChoice[]>([]);
  public readonly appOrigins = input<string[]>([]);
  public readonly checkPages = input<(urls: string[]) => Promise<{ url: string; title: string }[]>>();
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly journalForm = form(this.formData, (path) => validateVestTree(path, journalValidations as any));
  private readonly validationResult = vestErrors(this.journalForm);

  /** the caps the Vest suite enforces */
  protected readonly titleMax = JOURNAL_TITLE_MAX;
  protected readonly subTitleMax = JOURNAL_SUBTITLE_MAX;
  protected readonly labelMax = JOURNAL_LABEL_MAX;
  protected readonly pageAddressMax = PAGE_ADDRESS_MAX;
  protected readonly anyCharMask = AnyCharacterMask;

  public constructor() {
    effect(() => this.valid.emit(this.journalForm().valid()));
  }

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly title = computed(() => this.formData()?.title ?? '');
  protected readonly subTitle = computed(() => this.formData()?.subTitle ?? '');
  protected readonly coverImageKey = computed(() => this.formData()?.coverImageKey ?? '');
  protected readonly coverLabel = computed(() => this.formData()?.coverLabel ?? '');
  protected readonly lastPageLabel = computed(() => this.formData()?.lastPageLabel ?? '');

  protected readonly titleErrors = computed(() => this.validationResult().getErrors('title'));
  protected readonly subTitleErrors = computed(() => this.validationResult().getErrors('subTitle'));
  protected readonly coverLabelErrors = computed(() => this.validationResult().getErrors('coverLabel'));
  protected readonly lastPageLabelErrors = computed(() => this.validationResult().getErrors('lastPageLabel'));

  protected readonly titleI18n = computed(() => ({
    name: 'title', label: this.i18n().edit_title_label(), placeholder: this.i18n().edit_title_ph(), helper: '',
  } as TextInputI18n));
  protected readonly subTitleI18n = computed(() => ({
    name: 'subTitle', label: this.i18n().edit_subtitle_label(), placeholder: this.i18n().edit_subtitle_ph(), helper: '',
  } as TextInputI18n));
  protected readonly coverLabelI18n = computed(() => ({
    name: 'coverLabel', label: this.i18n().edit_cover_label_label(), placeholder: '', helper: this.i18n().edit_cover_label_helper(),
  } as TextInputI18n));
  protected readonly lastPageLabelI18n = computed(() => ({
    name: 'lastPageLabel', label: this.i18n().edit_last_page_label(), placeholder: '', helper: this.i18n().edit_last_page_helper(),
  } as TextInputI18n));

  protected readonly footerKey = computed(() => this.formData()?.footerKey ?? '');
  protected readonly guestPageUrls = computed(() => this.formData()?.guestPageUrls ?? []);
  protected readonly showAlbum = computed(() => this.formData()?.showAlbum ?? false);

  protected readonly footerOptions = computed(() =>
    footerSelectOptions(this.footers(), this.footerKey(), this.i18n().edit_footer_none(), this.i18n().edit_footer_unknown()));
  protected readonly footerI18n = computed(() => ({ name: 'footerKey', label: this.i18n().edit_footer_label() } as StringSelectI18n));
  protected readonly albumI18n = computed(() => ({ name: 'showAlbum', label: this.i18n().edit_album_label(), helper: '' } as CheckboxI18n));

  /** why the last entry was not added; cleared with the next entry and with a fresh form */
  private readonly pageProblem = linkedSignal<boolean, GuestPageProblem>({ source: this.showForm, computation: () => '' });
  protected readonly footerKeyErrors = computed(() => this.validationResult().getErrors('footerKey'));
  protected readonly showAlbumErrors = computed(() => this.validationResult().getErrors('showAlbum'));
  protected readonly guestPageErrors = computed(() => {
    const problem = this.pageProblem();
    if (problem) return [problem === 'max' ? JOURNAL_I18N_KEYS.edit_pages_max : JOURNAL_I18N_KEYS.edit_pages_invalid];
    return this.validationResult().getErrors('guestPageUrls');
  });

  /** the titles guests see; offline or on failure there are none and the paths show */
  private readonly checkedPages = resource({
    // a string, sorted: a new order asks nothing again
    params: () => [...this.guestPageUrls()].sort().join('\n') || undefined,
    loader: async ({ params }) => (await this.checkPages()?.(params.split('\n')).catch(() => [])) ?? [],
  });
  protected readonly pageLabels = computed(() => guestPageLabels(this.checkedPages.value() ?? [], this.i18n().edit_pages_hidden()));

  protected coverName(n: number): string {
    return fill(this.i18n().edit_cover_n(), { n });
  }

  /** The next entry is being typed. The list control says nothing about an entry it holds already, so the message goes here. */
  protected onPageTyping(): void {
    this.pageProblem.set('');
  }

  protected onPagesChange(emitted: string[]): void {
    const current = this.guestPageUrls();
    const { paths, problem } = editGuestPages(current, emitted, this.appOrigins());
    this.pageProblem.set(problem);
    if (paths.join('\n') !== current.join('\n')) this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, guestPageUrls: paths }));
  }

  protected onFieldChange(fieldName: keyof JournalFormModel, fieldValue: string | boolean): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }
}
