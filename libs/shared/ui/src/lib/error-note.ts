import { Component, computed, inject, input } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { IonItem, IonNote } from '@ionic/angular';
import { Observable, of } from 'rxjs';

import { ColorsIonic } from '@okr/shared-categories';
import { ColorIonic } from '@okr/shared-models';
import { I18nService } from '@okr/shared-i18n';
import { coerceBoolean, fill, SHARED_VALIDATION_PFX } from '@okr/shared-util-core';

@Component({
  selector: 'okr-error-note',
  standalone: true,
  imports: [
    IonNote, IonItem
  ],
  template: `
    @if(hasErrors()) {
      @if (isInline()) {
        <!-- bare note: the caller supplies the layout (e.g. the textarea-input footer row) -->
        <ion-note [color]="colorName()">{{error()}}</ion-note>
      } @else {
        <ion-item lines="none">
          <ion-note [color]="colorName()">{{error()}}</ion-note>
        </ion-item>
      }
    }
  `
})
export class ErrorNote {
  private readonly i18nService = inject(I18nService);

  // inputs
  public errors = input.required<string[]>();
  public color = input<ColorIonic>(ColorIonic.Danger);
  /** Render without the ion-item wrapper so the note can sit in a caller-provided row. */
  public inline = input(false);
  /** Values for `{name}` placeholders in the translated message (single braces, see fill()); {} fills nothing. */
  public params = input<Record<string, string | number>>({});

  // computed
  protected hasErrors = computed(() => this.errors().length > 0);
  protected isInline = computed(() => coerceBoolean(this.inline()));
  /** ColorIonic is a numeric enum; ion-color needs the name ('danger'), not the ordinal. */
  protected colorName = computed(() => ColorsIonic[this.color()].name);
  private readonly errorRef = rxResource({
    params: () => ({
      errors: this.errors()
    }),
    stream: ({params}) => this.translate(params.errors) });
  protected error = computed (() => fill((this.errorRef.value() as string) ?? '', this.params()));
  
  // passing constants to the template
  protected colorsIonic = ColorsIonic;

  private translate(keys: string[]): Observable<string> {
    if (!keys || keys.length === 0) return of('');
    const key = keys[0];
    // I18nService loads a lazy scope before it resolves the key, which plain selectTranslate does not.
    // A scoped key ('@finance/expense/feature.validation.x') is used as it is; a bare one ('required')
    // is a shared validation text, kept in its own scope so it stays out of the startup bundle.
    return this.i18nService.translate(key.startsWith('@') ? key : `${SHARED_VALIDATION_PFX}${key}`);
  }
}
