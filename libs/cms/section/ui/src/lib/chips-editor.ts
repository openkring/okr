import { Component, computed, input, model, signal } from '@angular/core';
import { IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonChip, IonIcon, IonLabel, IonNote } from '@ionic/angular';

import { TILE_CHIPS_MAX } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ErrorNote, TextInput, TextInputI18n } from '@okr/shared-ui';
import { addChip, SectionI18n, TILE_CHIP_LENGTH } from '@okr/cms-section-util';

/**
 * The free-text keywords of a tile (spec 1.214 §5.4): type one, add it with the button or the Enter key, remove it
 * with its cross. `okr-chips` only picks from a catalogue of stored tags, which these keywords are not. A card of its
 * own, last in the tile form (building-forms rule 7). The limits are the constants the tile suite enforces.
 */
@Component({
  selector: 'okr-section-chips-editor',
  standalone: true,
  imports: [TextInput, ErrorNote, SvgIconPipe, IonCard, IonCardHeader, IonCardTitle, IonCardContent, IonChip, IonIcon, IonLabel, IonButton, IonNote],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    .entry { display: flex; align-items: center; gap: 8px; }
    .entry okr-text-input { flex: 1; }
  `],
  template: `
    <ion-card>
      <ion-card-header>
        <ion-card-title>{{ i18n().tiles_chips_label() }}</ion-card-title>
      </ion-card-header>
      <ion-card-content>
        @if (!isReadOnly()) {
          @if (isFull()) {
            <ion-note>{{ i18n().tiles_chips_full() }}</ion-note>
          } @else {
            <div class="entry" (keydown.enter)="onEnter($event)">
              <okr-text-input [i18n]="entryI18n()" [value]="entry()" (valueChange)="entry.set($event)"
                              [maxLength]="chipLength" [readOnly]="false" [showHelper]="true" />
              <ion-button fill="clear" [attr.aria-label]="i18n().tiles_chips_add()" (click)="onAdd()">
                <ion-icon slot="icon-only" src="{{ 'add-circle' | svgIcon }}" />
              </ion-button>
            </div>
          }
        }
        @for (chip of chips(); track $index; let i = $index) {
          <ion-chip color="primary">
            <ion-label>{{ chip }}</ion-label>
            @if (!isReadOnly()) {
              <ion-icon src="{{ 'cancel' | svgIcon }}" role="button" [attr.aria-label]="i18n().tiles_chips_remove()" (click)="onRemove(i)" />
            }
          </ion-chip>
        }
        <okr-error-note [errors]="errors()" />
      </ion-card-content>
    </ion-card>
  `,
})
export class ChipsEditor {
  // inputs
  public readonly chips = model<string[]>([]);
  public readonly readOnly = input(false);
  public readonly i18n = input.required<SectionI18n>();
  /** the messages of `chips` and `chips[i]` of the tile suite */
  public readonly errors = input<string[]>([]);

  /** kept in step with the cap the Vest suite enforces on each keyword */
  protected readonly chipLength = TILE_CHIP_LENGTH;
  protected readonly entry = signal('');
  protected readonly isReadOnly = computed(() => this.readOnly() === true);
  protected readonly isFull = computed(() => this.chips().length >= TILE_CHIPS_MAX);
  protected readonly entryI18n = computed((): TextInputI18n => ({
    name: 'chipEntry', label: this.i18n().tiles_chips_label(), placeholder: this.i18n().tiles_chips_placeholder(), helper: this.i18n().tiles_chips_helper(),
  }));

  protected onEnter(event: Event): void {
    event.preventDefault();
    this.onAdd();
  }

  protected onAdd(): void {
    if (this.isReadOnly()) return;
    const next = addChip(this.chips(), this.entry());
    if (next !== this.chips()) this.chips.set(next);
    this.entry.set('');
  }

  protected onRemove(index: number): void {
    if (!this.isReadOnly()) this.chips.update((chips) => chips.filter((_, i) => i !== index));
  }
}
