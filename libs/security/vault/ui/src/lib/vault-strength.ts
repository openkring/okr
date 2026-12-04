import { Component, computed, input } from '@angular/core';

import { passwordStrength, VaultI18n } from '@okr/security-vault-util';

const COLORS = ['danger', 'danger', 'warning', 'success', 'success'] as const;

/** A five-step strength meter for a password (0 very weak … 4 very strong). */
@Component({
  selector: 'okr-vault-strength',
  standalone: true,
  styles: [`
    :host { display: block; padding: 4px 16px 8px; }
    .bars { display: flex; gap: 4px; }
    .bar { flex: 1; height: 4px; border-radius: 2px; background: var(--ion-color-light-shade); }
    .bar.on.danger { background: var(--ion-color-danger); }
    .bar.on.warning { background: var(--ion-color-warning); }
    .bar.on.success { background: var(--ion-color-success); }
    .text { font-size: 12px; color: var(--ion-color-medium); margin-top: 2px; }
  `],
  template: `
    @if (value()) {
      <div class="bars" role="meter" [attr.aria-valuenow]="strength()" aria-valuemin="0" aria-valuemax="4" [attr.aria-label]="i18n().strength_label()">
        @for (b of bars; track b) {
          <span class="bar" [class.on]="b <= strength()" [class]="color()"></span>
        }
      </div>
      <div class="text">{{ i18n().strength_label() }}: {{ label() }}</div>
    }
  `,
})
export class VaultStrength {
  public readonly value = input('');
  public readonly i18n = input.required<VaultI18n>();

  protected readonly bars = [0, 1, 2, 3, 4];
  protected readonly strength = computed(() => passwordStrength(this.value()));
  protected readonly color = computed(() => COLORS[this.strength()]);
  protected readonly label = computed(() => {
    const i = this.i18n();
    return [i.strength_s0, i.strength_s1, i.strength_s2, i.strength_s3, i.strength_s4][this.strength()]();
  });
}
