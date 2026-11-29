import { Component, computed, DestroyRef, inject, input, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { IonButton, IonContent, IonIcon } from '@ionic/angular';
import { catchError, of, switchMap } from 'rxjs';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { Header, Spinner } from '@okr/shared-ui';
import { warn } from '@okr/shared-util-core';
import { VideoCallService } from '@okr/video-data-access';
import { callLinkState, VIDEO_I18N_KEYS } from '@okr/video-util';

import { VideoCallLauncherService } from './video-call-launcher.service';

/**
 * `/call/<callId>` — the link of an ad-hoc video call (spec 1.187 §8): the ring push's url and the big chat room's
 * «Video-Anruf läuft — beitreten» notice point here.
 *
 * - The call rings for me: the app's ringing screen already shows it, so the page only says «Der Anruf klingelt…».
 * - I am in a call that has not ended (in it, left it, or a member of a big room who was never rung): «Beitreten»
 *   → `rejoinVideoCall` → the shared call view, with «Verbinde…» while it runs.
 * - Anything else (ended, gone, not readable, not mine): «Der Anruf ist vorbei.».
 *
 * The call view is opened through the launcher, which loads it dynamically — this page never imports it statically.
 */
@Component({
  selector: 'okr-video-call-link-page',
  standalone: true,
  imports: [Header, Spinner, SvgIconPipe, IonContent, IonButton, IonIcon],
  styles: [`
    .call-link { max-width: 32rem; margin: 2rem auto; padding: 1rem; text-align: center; }
    .call-link p { color: var(--ion-color-medium); }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.title_call() }" [isRoot]="true" />
    <ion-content>
      @switch (state()) {
        @case ('loading') { <okr-spinner /> }
        @case ('ringing') {
          <div class="call-link"><p>{{ i18n.link_ringing() }}</p></div>
        }
        @case ('joinable') {
          <div class="call-link">
            <p>{{ i18n.link_running() }}</p>
            <ion-button color="success" [disabled]="joining()" (click)="join()">
              <ion-icon slot="start" src="{{ 'video' | svgIcon }}" />
              {{ i18n.link_join() }}
            </ion-button>
          </div>
        }
        @default {
          <div class="call-link"><p>{{ i18n.answer_ended() }}</p></div>
        }
      }
    </ion-content>
  `,
})
export class VideoCallLinkPage {
  private readonly appStore = inject(AppStore);
  private readonly videoCallService = inject(VideoCallService);
  private readonly launcher = inject(VideoCallLauncherService);
  protected readonly i18n = inject(I18nService).translateAll(VIDEO_I18N_KEYS);

  // route input — withComponentInputBinding sets it to undefined when absent, hence the coalesce
  public readonly callId = input<string>();
  private readonly id = computed(() => (this.callId() ?? '').trim());

  private readonly call = toSignal(
    toObservable(this.id).pipe(
      switchMap((id) => id
        ? this.videoCallService.watchCall(id).pipe(catchError((err: unknown) => {
          warn(`VideoCallLinkPage.watchCall(${id}): ${err}`);
          return of(undefined);
        }))
        : of(undefined)),
    ),
    // null = the first snapshot has not arrived yet; undefined = gone or not readable
    { initialValue: null });

  /** Ticks every second, so «klingelt…» turns into «vorbei» when my ring times out. */
  private readonly now = signal(new Date().toISOString());

  protected readonly state = computed(() => {
    const call = this.call();
    if (call === null) return 'loading';
    return callLinkState(call, this.appStore.currentUser()?.personKey ?? '', this.appStore.tenantId(), this.now());
  });

  protected readonly joining = signal(false);

  constructor() {
    const clock = setInterval(() => this.now.set(new Date().toISOString()), 1000);
    inject(DestroyRef).onDestroy(() => clearInterval(clock));
  }

  /** «Beitreten»: a new pass from `rejoinVideoCall`, then the call view; a refusal or an error ends in a toast. */
  protected async join(): Promise<void> {
    const call = this.call();
    const callId = this.id();
    if (this.joining() || !callId || !call) return;
    this.joining.set(true);
    const loading = await this.launcher.showConnecting();
    try {
      const res = await this.videoCallService.rejoin(callId);
      if (!res.ok) {
        await loading?.dismiss().catch(() => undefined);
        await this.launcher.toast(res.reason === 'not-participant' ? VIDEO_I18N_KEYS.answer_ended : this.launcher.refusalKey(res.reason));
        return;
      }
      const component = await this.launcher.loadCallView();
      await loading?.dismiss().catch(() => undefined);
      await this.launcher.openCall(call.origin, callId, res, component);
    } catch (err) {
      warn(`VideoCallLinkPage.join(${callId}): ${err}`);
      await loading?.dismiss().catch(() => undefined);
      await this.launcher.toast(VIDEO_I18N_KEYS.answer_error);
    } finally {
      this.joining.set(false);
    }
  }
}
