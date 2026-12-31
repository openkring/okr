import { Component, computed, DestroyRef, DOCUMENT, effect, inject, input, PLATFORM_ID, signal, untracked } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { DomSanitizer } from '@angular/platform-browser';
import { IonButton, IonCard, IonCardContent, IonSpinner } from '@ionic/angular';

import { ENV } from '@okr/shared-config';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { IframeSection } from '@okr/shared-models';
import { OptionalCardHeader, Spinner } from '@okr/shared-ui';
import { isIosApp } from '@okr/shared-util-angular';
import { DateFormat, fill, getSafeFrameUrl, getTodayStr, isOwnEmbedPath, publicAppOrigin } from '@okr/shared-util-core';
import {
  IFRAME_SECTION_I18N_KEYS, IFRAME_TIMEOUT_MS, IframeEvent, iframeHeightCss, iframeHost, iframeLoadEvent, iframeProblemOf, IframeSectionI18n, IframeState,
  initialIframeState, isFramableInIosApp, nextIframeState
} from '@okr/cms-section-util';

@Component({
  selector: 'okr-iframe-section',
  standalone: true,
  imports: [
    Spinner, OptionalCardHeader,
    IonButton, IonCard, IonCardContent, IonSpinner
  ],
  styles: [`
    ion-card-content { padding: 0px; }
    ion-card { padding: 0px; margin: 0px; border: 0px; box-shadow: none !important;}
    .frame { position: relative; }
    iframe { display: block; width: 100%; height: 100%; border: none; }
    iframe.waiting { visibility: hidden; }
    .status {
      position: absolute; inset: 0; overflow: auto; padding: 16px; box-sizing: border-box;
      display: flex; flex-direction: column; align-items: center; justify-content: safe center; gap: 12px;
      text-align: center; color: var(--ion-text-color);
    }
    .status h2, .status p, .status dl, .status dd { margin: 0; }
    .status h2 { font-size: 1.2rem; font-weight: 600; }
    .status p { max-width: 36rem; }
    .status dl { display: grid; grid-template-columns: auto auto; gap: 4px 12px; text-align: start; font-size: 0.9rem; color: var(--ion-color-medium-shade); }
    .status dd { overflow-wrap: anywhere; }
    .actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
  `],
  template: `
    @if(section()) {
      <ion-card>
        <okr-optional-card-header [intro]="section()?.intro" [introPosition]="section()?.introPosition"  [title]="title()" [subTitle]="subTitle()" />
        <ion-card-content>
          @if(link()) {
            <div class="frame" [style.height]="height()">
              @if(url(); as url) {
                <!-- a new attempt is a new iframe: a frame of another website cannot be reloaded from here -->
                @for(attempt of [attempt()]; track attempt) {
                  <iframe
                    [class.waiting]="state() !== 'loaded'"
                    [src]="url"
                    (load)="onLoad($event)"
                    [title]="title() || host()"
                    allow="autoplay;fullscreen"
                    allowfullscreen
                    frameborder="0">
                  </iframe>
                }
              }
              @if(message(); as message) {
                <div class="status" role="alert">
                  <h2>{{ message.title }}</h2>
                  <p>{{ message.text }}</p>
                  <dl>
                    @if(host()) {
                      <dt>{{ i18n.website() }}</dt><dd>{{ host() }}</dd>
                    }
                    <dt>{{ i18n.since() }}</dt><dd>{{ startedAt() }}</dd>
                  </dl>
                  <div class="actions">
                    @if(problem() !== 'blocked' && problem() !== 'external') {
                      <ion-button (click)="start()">{{ i18n.retry() }}</ion-button>
                    }
                    @if(host()) {
                      <ion-button fill="outline" [href]="link()" target="_blank" rel="noopener noreferrer">{{ i18n.open() }}</ion-button>
                    }
                  </div>
                </div>
              } @else if(state() === 'loading') {
                <div class="status" role="status">
                  <ion-spinner />
                  <p>{{ loadingText() }}</p>
                </div>
              }
            </div>
          }
        </ion-card-content>
      </ion-card>

    } @else {
      <okr-spinner />
    }
  `
})
export class IframeSectionComponent {
  private readonly sanitizer = inject(DomSanitizer);
  private readonly document = inject(DOCUMENT);
  private readonly appStore = inject(AppStore);
  private readonly isPortal = inject(ENV).tenantMode === 'runtime';
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  protected readonly i18n: IframeSectionI18n = inject(I18nService).translateAll(IFRAME_SECTION_I18N_KEYS);

  public section = input<IframeSection>();

  /** the chosen height (S, M, L, full); a section stored before 2026-11-27 takes the one nearest to its free css */
  protected height = computed(() => iframeHeightCss(this.section()?.properties));
  public title = computed(() => this.section()?.title ?? '');
  protected subTitle = computed(() => this.section()?.subTitle);
  /**
   * The portal (one native app for all tenants) does not contain the pages a tenant app ships, so it takes them from the tenant's app.
   * That app has to allow it: `frame-ancestors capacitor://localhost` for `/assets/embed/**` in firebase.json.
   */
  private readonly portalUrl = computed(() => {
    const url = this.section()?.properties?.url;
    if (!this.isPortal || !isOwnEmbedPath(url)) return undefined;
    return publicAppOrigin(this.appStore.appConfig().appDomain, this.appStore.tenantId()) + url;
  });
  protected readonly link = computed(() => this.portalUrl() ?? this.section()?.properties?.url ?? '');
  protected readonly host = computed(() => iframeHost(this.link()));
  /** a page that ships with the app: it has no host and needs no connection (service worker, native bundle) */
  private readonly isOwn = computed(() => isOwnEmbedPath(this.link()));
  /** what the messages call the page */
  private readonly pageName = computed(() => this.host() || this.title());
  // Only trust the editor-supplied URL after validating it against the embed
  // host allowlist (H-3) — otherwise a javascript:/data: or foreign-host URL
  // would be stored XSS. An invalid URL renders no iframe at all: binding a
  // plain string to [src] makes Angular throw NG0904 on every CD pass (SC7-6).
  private readonly safeUrl = computed(() => this.portalUrl() ?? getSafeFrameUrl(this.link()));
  // Offline there is no iframe either: it could only show the browser's own error page. Nor for a page this client cannot frame.
  protected url = computed(() => {
    const safe = this.state() === 'offline' || this.state() === 'external' ? null : this.safeUrl();
    return safe ? this.sanitizer.bypassSecurityTrustResourceUrl(safe) : null;
  });

  // loading
  protected readonly state = signal<IframeState>('loading');
  protected readonly attempt = signal(0);
  protected readonly startedAt = signal('');
  protected readonly problem = computed(() => iframeProblemOf(this.state()));
  protected readonly loadingText = computed(() => fill(this.i18n.loading(), { host: this.pageName() }));
  protected readonly message = computed(() => {
    const problem = this.problem();
    if (!problem) return undefined;
    return {
      title: this.i18n[`${problem}_title`](),
      text: fill(this.i18n[`${problem}_text`](), { host: this.pageName(), seconds: IFRAME_TIMEOUT_MS / 1000 }),
    };
  });
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    if (!this.isBrowser) return;
    effect(() => {
      this.safeUrl(); // the only dependency: another page starts over
      untracked(() => this.start());
    });
    // the browser reports a frame its security rules refuse only here; the frame itself just stays white
    const onViolation = (event: SecurityPolicyViolationEvent): void => {
      const host = this.host();
      if (event.effectiveDirective === 'frame-src' && host !== '' && iframeHost(event.blockedURI) === host) this.onEvent('refused');
    };
    this.document.addEventListener('securitypolicyviolation', onViolation);
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.timer);
      this.document.removeEventListener('securitypolicyviolation', onViolation);
    });
  }

  /** Loads the page, again on every retry. */
  protected start(): void {
    clearTimeout(this.timer);
    this.startedAt.set(getTodayStr(DateFormat.ViewDateTime));
    this.state.set(initialIframeState(this.safeUrl() !== null, this.isOwn() || navigator.onLine, !isIosApp() || isFramableInIosApp(this.host())));
    this.attempt.update(n => n + 1);
    if (this.state() === 'loading') this.timer = setTimeout(() => this.onEvent('timeout'), IFRAME_TIMEOUT_MS);
  }

  /** The empty page every new iframe starts with does not count, see `iframeLoadEvent`. */
  protected onLoad(event: Event): void {
    const loaded = iframeLoadEvent((event.target as HTMLIFrameElement).contentDocument?.URL, this.isOwn());
    if (loaded) this.onEvent(loaded);
  }

  protected onEvent(event: IframeEvent): void {
    this.state.update(state => nextIframeState(state, event, this.isOwn() || navigator.onLine));
  }
}
