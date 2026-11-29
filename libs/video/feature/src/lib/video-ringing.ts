import { afterNextRender, Component, DestroyRef, inject, input, output } from '@angular/core';
import { IonButton, IonIcon } from '@ionic/angular';

import { AvatarPipe } from '@okr/avatar-ui';
import { I18nService } from '@okr/shared-i18n';
import { CallModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ImgDirective } from '@okr/shared-ui';
import { VIDEO_I18N_KEYS } from '@okr/video-util';

import { RingTone } from './ring-tone';

/**
 * The full-screen ringing screen of an incoming video call (spec 1.187 §6): the caller's avatar and name,
 * «möchte mit dir einen Video-Anruf starten», a looping ring, **Annehmen** (green) and **Ablehnen** (red).
 *
 * Presentational only: `VideoRingingHostService` mounts it on `document.body` (dynamic import, never in the eager
 * bundle), feeds it the call and unmounts it when the call stops ringing for me — the ring stops with it.
 * The surface is theme-independent, like the call view: black with white text in light and dark mode alike.
 */
@Component({
  selector: 'okr-video-ringing',
  standalone: true,
  imports: [IonButton, IonIcon, SvgIconPipe, AvatarPipe, ImgDirective],
  host: {
    role: 'alertdialog',
    'aria-modal': 'true',
    'aria-labelledby': 'okr-video-ringing-name',
    'aria-describedby': 'okr-video-ringing-message',
  },
  styles: [`
    :host {
      --okr-call-surface: #000;
      --okr-call-on-surface: #fff;
      position: fixed;
      inset: 0;
      z-index: 40000;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 16px;
      padding: max(24px, env(safe-area-inset-top)) 24px max(24px, env(safe-area-inset-bottom));
      background: var(--okr-call-surface);
      color: var(--okr-call-on-surface);
      text-align: center;
    }
    .caller-avatar { width: 128px; height: 128px; border-radius: 50%; object-fit: cover;
      background: color-mix(in srgb, var(--okr-call-on-surface) 15%, transparent); }
    .caller-name { margin: 8px 0 0; font-size: 1.6em; font-weight: 600; }
    .caller-message { margin: 0; opacity: 0.8; }
    .ringing-actions { display: flex; gap: 48px; margin-top: 48px; }
    .ringing-action { display: flex; flex-direction: column; align-items: center; gap: 8px; }
    .call-fab { --border-radius: 50%; width: 64px; height: 64px; }
  `],
  template: `
    <img okrImg class="caller-avatar" src="{{ 'person.' + call().callerKey | avatar:'person' }}" alt="" />
    <h2 id="okr-video-ringing-name" class="caller-name">{{ call().callerName }}</h2>
    <p id="okr-video-ringing-message" class="caller-message">{{ i18n.ringing_message() }}</p>
    <div class="ringing-actions">
      <div class="ringing-action">
        <ion-button class="call-fab" color="danger" [attr.aria-label]="i18n.ringing_decline()" (click)="decline.emit()">
          <ion-icon slot="icon-only" src="{{ 'cancel' | svgIcon }}" />
        </ion-button>
        <span>{{ i18n.ringing_decline() }}</span>
      </div>
      <div class="ringing-action">
        <ion-button class="call-fab" color="success" [attr.aria-label]="i18n.ringing_accept()" (click)="accept.emit()">
          <ion-icon slot="icon-only" src="{{ 'video' | svgIcon }}" />
        </ion-button>
        <span>{{ i18n.ringing_accept() }}</span>
      </div>
    </div>
  `,
})
export class VideoRinging {
  protected readonly i18n = inject(I18nService).translateAll(VIDEO_I18N_KEYS);

  public readonly call = input.required<CallModel>();
  /** «Annehmen» */
  public readonly accept = output<void>();
  /** «Ablehnen» */
  public readonly decline = output<void>();

  constructor() {
    // the ring lives exactly as long as the screen: created when it shows, closed when it goes
    const tone = new RingTone();
    afterNextRender(() => tone.start());
    inject(DestroyRef).onDestroy(() => tone.stop());
  }
}
