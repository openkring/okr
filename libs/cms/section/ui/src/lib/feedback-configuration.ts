import { Component, computed, input, output } from '@angular/core';
import { IonCard, IonCardContent, IonCardHeader, IonCardTitle } from '@ionic/angular';

import { SECTION_FEEDBACK_DEFAULT, SectionFeedback } from '@okr/shared-models';
import { Checkbox, CheckboxI18n } from '@okr/shared-ui';
import { SectionI18n } from '@okr/cms-section-util';

/**
 * Travel journal (spec 1.154 §7): where guests and authors may comment and react.
 * Shows the stored value (absent = all on) and emits the complete four-field object, but only when the user
 * changes a toggle — so opening a section never writes a `feedback` object.
 */
@Component({
  selector: 'okr-feedback-config',
  standalone: true,
  imports: [Checkbox, IonCard, IonCardHeader, IonCardTitle, IonCardContent],
  // the columns follow the space the card has, not the viewport: in the narrow side panel of the canvas editors a
  // viewport breakpoint would still pick two columns and wrap the labels in the middle of a word
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px;} }
    .toggles { display: grid; grid-template-columns: repeat(auto-fit, minmax(max(14rem, calc(50% - 16px)), 1fr)); gap: 0 16px; margin-top: 8px; }
  `],
  template: `
    <ion-card>
      <ion-card-header>
        <ion-card-title>{{ i18n().feedback_title() }}</ion-card-title>
      </ion-card-header>
      <ion-card-content>
        <small>{{ i18n().feedback_helper() }}</small>
        <div class="toggles">
          <okr-checkbox [i18n]="commentsI18n()" [checked]="value().comments" (checkedChange)="onChange('comments', $event)" [readOnly]="readOnly()" />
          <okr-checkbox [i18n]="reactionsI18n()" [checked]="value().reactions" (checkedChange)="onChange('reactions', $event)" [readOnly]="readOnly()" />
          @if (showImages()) {
            <okr-checkbox [i18n]="imageCommentsI18n()" [checked]="value().imageComments" (checkedChange)="onChange('imageComments', $event)" [readOnly]="readOnly()" />
            <okr-checkbox [i18n]="imageReactionsI18n()" [checked]="value().imageReactions" (checkedChange)="onChange('imageReactions', $event)" [readOnly]="readOnly()" />
          }
        </div>
      </ion-card-content>
    </ion-card>
  `
})
export class FeedbackConfiguration {
  /** the stored value; undefined = not configured = everything on */
  public readonly feedback = input<SectionFeedback | undefined>(undefined);
  /** article and album only: the two image toggles */
  public readonly showImages = input(false);
  public readonly readOnly = input(true);
  public readonly i18n = input.required<SectionI18n>();
  public readonly feedbackChange = output<SectionFeedback>();

  protected readonly value = computed(() => this.feedback() ?? SECTION_FEEDBACK_DEFAULT);

  protected commentsI18n = computed(() => ({ name: 'feedbackComments', label: this.i18n().feedback_comments(), helper: '' } as CheckboxI18n));
  protected reactionsI18n = computed(() => ({ name: 'feedbackReactions', label: this.i18n().feedback_reactions(), helper: '' } as CheckboxI18n));
  protected imageCommentsI18n = computed(() => ({ name: 'feedbackImageComments', label: this.i18n().feedback_image_comments(), helper: '' } as CheckboxI18n));
  protected imageReactionsI18n = computed(() => ({ name: 'feedbackImageReactions', label: this.i18n().feedback_image_reactions(), helper: '' } as CheckboxI18n));

  protected onChange(key: keyof SectionFeedback, checked: boolean): void {
    if (this.readOnly() || this.value()[key] === checked) return;
    this.feedbackChange.emit({ ...this.value(), [key]: checked });
  }
}
