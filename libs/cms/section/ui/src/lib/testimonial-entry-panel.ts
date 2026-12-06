import { Component, computed, input, output } from '@angular/core';
import { IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonIcon, IonNote } from '@ionic/angular';

import { URL_LENGTH } from '@okr/shared-constants';
import { TestimonialEntry } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ErrorNote, TextareaInput, TextareaInputI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import {
  getFieldErrors, SectionErrors, TESTIMONIAL_DETAIL_LENGTH, TESTIMONIAL_NAME_LENGTH, TESTIMONIAL_QUOTE_LENGTH, testimonialEntryField,
  type TestimonialEditorI18n,
} from '@okr/cms-section-util';

type EntryField = keyof TestimonialEntry;

/**
 * The settings of one testimonial card (spec 1.202 §3.1), shown in the testimonial editor's panel while the card is selected.
 * Quote, name, role and portrait are basic; the long version and the link stand behind «Erweitert» (`advanced`) unless they have an
 * error. Every change emits the whole entry once; moving and removing are the editor's (`move`, `remove`).
 */
@Component({
  selector: 'okr-testimonial-entry-panel',
  standalone: true,
  imports: [SvgIconPipe, ErrorNote, TextInput, TextareaInput, IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonIcon, IonNote],
  styles: [`
    ion-card-header { display: flex; flex-direction: row; align-items: center; gap: 4px; }
    ion-card-title { flex: 1; font-size: 1rem; }
    ion-card-header ion-button { margin: 0; }
    .consent { display: block; margin: 8px 16px 0; font-size: 0.85rem; }
  `],
  template: `
    @let t = i18n();
    <ion-card>
      <ion-card-header>
        <ion-card-title>{{ t.testimonial_editor_panel_entry() }} {{ index() + 1 }}</ion-card-title>
        <ion-button fill="clear" size="small" [disabled]="index() === 0" [title]="t.testimonial_editor_entry_moveBack()"
          [attr.aria-label]="t.testimonial_editor_entry_moveBack()" (click)="move.emit(-1)">
          <ion-icon slot="icon-only" src="{{ 'arrow-back' | svgIcon }}" aria-hidden="true" />
        </ion-button>
        <ion-button fill="clear" size="small" [disabled]="index() >= count() - 1" [title]="t.testimonial_editor_entry_moveForward()"
          [attr.aria-label]="t.testimonial_editor_entry_moveForward()" (click)="move.emit(1)">
          <ion-icon slot="icon-only" src="{{ 'arrow-forward' | svgIcon }}" aria-hidden="true" />
        </ion-button>
        <ion-button fill="clear" size="small" color="danger" [title]="t.testimonial_editor_entry_remove()"
          [attr.aria-label]="t.testimonial_editor_entry_remove()" (click)="remove.emit()">
          <ion-icon slot="icon-only" src="{{ 'trash' | svgIcon }}" aria-hidden="true" />
        </ion-button>
      </ion-card-header>
      <ion-card-content>
        <okr-textarea-input [i18n]="quoteI18n()" [value]="entry().quote ?? ''" (valueChange)="set('quote', $event)" [maxLength]="quoteLength"
          [rows]="4" [errors]="errorsFor('quote')" [showHelper]="false" [readOnly]="false" />
        <okr-text-input [i18n]="authorNameI18n()" [value]="entry().authorName ?? ''" (valueChange)="set('authorName', $event)" [maxLength]="nameLength" [readOnly]="false" />
        <okr-error-note [errors]="errorsFor('authorName')" />
        <okr-text-input [i18n]="authorRoleI18n()" [value]="entry().authorRole ?? ''" (valueChange)="set('authorRole', $event)" [maxLength]="nameLength" [readOnly]="false" />
        <okr-error-note [errors]="errorsFor('authorRole')" />
        <okr-text-input [i18n]="imageUrlI18n()" [value]="entry().imageUrl ?? ''" (valueChange)="set('imageUrl', $event)" [maxLength]="urlLength" [showHelper]="true" [readOnly]="false" />
        <okr-error-note [errors]="errorsFor('imageUrl')" />
        @if (advanced() || errorsFor('detail').length > 0) {
          <okr-textarea-input [i18n]="detailI18n()" [value]="entry().detail ?? ''" (valueChange)="set('detail', $event)" [maxLength]="detailLength"
            [rows]="5" [errors]="errorsFor('detail')" [showHelper]="true" [readOnly]="false" />
        }
        @if (advanced() || errorsFor('link').length > 0) {
          <okr-text-input [i18n]="linkI18n()" [value]="entry().link ?? ''" (valueChange)="set('link', $event)" [maxLength]="urlLength" [showHelper]="true" [readOnly]="false" />
          <okr-error-note [errors]="errorsFor('link')" />
        }
      </ion-card-content>
      <ion-note class="consent">{{ t.testimonial_editor_entry_consent() }}</ion-note>
    </ion-card>
  `,
})
export class TestimonialEntryPanel {
  // inputs
  public readonly entry = input.required<TestimonialEntry>();
  public readonly index = input.required<number>();
  public readonly count = input.required<number>();
  /** «Erweitert»: shows the long version and the link */
  public readonly advanced = input(false);
  /** vest field name -> messages of the running section suite */
  public readonly errors = input<SectionErrors>({});
  public readonly i18n = input.required<TestimonialEditorI18n>();

  // outputs
  public readonly entryChange = output<TestimonialEntry>();
  public readonly move = output<-1 | 1>();
  public readonly remove = output<void>();

  protected readonly quoteLength = TESTIMONIAL_QUOTE_LENGTH;
  protected readonly nameLength = TESTIMONIAL_NAME_LENGTH;
  protected readonly detailLength = TESTIMONIAL_DETAIL_LENGTH;
  protected readonly urlLength = URL_LENGTH;

  protected readonly quoteI18n = computed<TextareaInputI18n>(() => ({
    name: 'quote', label: this.i18n().testimonial_editor_entry_quote_label(), placeholder: this.i18n().testimonial_editor_entry_quote_placeholder(),
  }));
  protected readonly authorNameI18n = computed<TextInputI18n>(() => ({
    name: 'authorName', label: this.i18n().testimonial_editor_entry_authorName_label(), placeholder: this.i18n().testimonial_editor_entry_authorName_placeholder(), helper: '',
  }));
  protected readonly authorRoleI18n = computed<TextInputI18n>(() => ({
    name: 'authorRole', label: this.i18n().testimonial_editor_entry_authorRole_label(), placeholder: this.i18n().testimonial_editor_entry_authorRole_placeholder(), helper: '',
  }));
  protected readonly imageUrlI18n = computed<TextInputI18n>(() => ({
    name: 'imageUrl', label: this.i18n().testimonial_editor_entry_imageUrl_label(), placeholder: this.i18n().testimonial_editor_entry_imageUrl_placeholder(),
    helper: this.i18n().testimonial_editor_entry_imageUrl_helper(),
  }));
  protected readonly detailI18n = computed<TextareaInputI18n>(() => ({
    name: 'detail', label: this.i18n().testimonial_editor_entry_detail_label(), placeholder: this.i18n().testimonial_editor_entry_detail_placeholder(),
    helper: this.i18n().testimonial_editor_entry_detail_helper(),
  }));
  protected readonly linkI18n = computed<TextInputI18n>(() => ({
    name: 'link', label: this.i18n().testimonial_editor_entry_link_label(), placeholder: this.i18n().testimonial_editor_entry_link_placeholder(),
    helper: this.i18n().testimonial_editor_entry_link_helper(),
  }));

  protected set(field: EntryField, value: string | null | undefined): void {
    const next = value ?? '';
    if ((this.entry()[field] ?? '') !== next) this.entryChange.emit({ ...this.entry(), [field]: next });
  }

  /** messages of a field of this card */
  protected errorsFor(field: EntryField): string[] {
    return getFieldErrors(this.errors(), testimonialEntryField(this.index(), field));
  }
}
