import { Component, computed, inject, input, model } from '@angular/core';
import { IonChip, IonItem, IonLabel, ModalController } from '@ionic/angular';

import { error } from '@okr/shared-util-angular';
import { coerceBoolean } from '@okr/shared-util-core';

import { TileControl } from './tile-control.directive';


/**
 * Color is in hex format e.g. #FF0000 for red.
 * The color picker is a simple input field with a color picker.
 */
@Component({
  selector: 'okr-color',
  standalone: true,
  imports: [
    TileControl,
    IonItem, IonLabel, IonChip
  ],
  styles: [`
    ion-chip {
      width: 32px;
      border-color: black;
      border-style: solid;
      border-width: 1px;
    }
    ion-chip:focus-visible { outline: 2px solid var(--ion-color-primary); outline-offset: 2px; }
  `],
  template: `
    <ion-item lines="none">
      @if (!isCompact()) { <ion-label>{{ label() }}</ion-label> }
      <ion-chip (click)="selectColor()" [okrTileControl]="label() + ' ' + hexColor()" [tileEnabled]="!isReadOnly()" style="background-color: {{ hexColor() }}" />
      @if (!isCompact()) { <ion-label>{{ hexColor() }}</ion-label> }
    </ion-item>
  `
})
export class Color {
  private readonly modalController = inject(ModalController);

  // inputs
  public hexColor = model<string>('#ffffcc');
  public label = input.required<string>();
  public readOnly = input.required<boolean>();
  /** true shows only the coloured circle; label and hex code stay available to screen readers */
  public compact = input(false);
  protected isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected isCompact = computed(() => coerceBoolean(this.compact()));

  // actions
  public async selectColor(): Promise<void> {
    if (!this.isReadOnly()) {
      // Lazy: @iplab/ngx-color-picker is a template dependency of ColorSelectModal, so the whole
      // modal has to arrive dynamically — and it must stay out of the barrel, or the re-export
      // binds it anyway. See perf-baselines.md, »Die bindende Kante ist das Barrel«.
      const { ColorSelectModal } = await import('./color-select.modal');
      const modal = await this.modalController.create({
        component: ColorSelectModal,
        cssClass: 'modal-fit',
        componentProps: {
          hexColor: this.hexColor()
        }
      });
      modal.present();
      try {
        const { data, role} = await modal.onWillDismiss();
        if (role === 'confirm') {
          this.hexColor.set(data);
        }
      }
      catch (ex) {
        error(undefined, 'Color.selectColor -> ERROR: ' + JSON.stringify(ex));
      }
    }
  }
}
