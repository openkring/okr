import { Component, computed, inject, input, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { IonButton, IonCard, IonCardContent, IonCardHeader, IonCardSubtitle, IonCardTitle, IonContent, IonHeader, IonNote, IonTitle, IonToolbar } from '@ionic/angular';
import { from, of } from 'rxjs';

import { I18nService } from '@okr/shared-i18n';
import { EmptyList, PasswordInput, PasswordInputI18n, Spinner } from '@okr/shared-ui';
import { FileTransferError, FileTransferService } from '@okr/content-file-transfer-data-access';
import { FileTransferCard, FileTransferOpenEvent } from '@okr/content-file-transfer-ui';
import { fill } from '@okr/shared-util-core';
import {
  FILE_TRANSFER_I18N_KEYS, FileTransferI18n, FileTransferView, formatFileTransferExpiry, openFileTransferFile,
} from '@okr/content-file-transfer-util';


type PublicFailure = 'notFound' | 'expired' | 'rateLimited' | 'unavailable' | 'other';

function toFailure(error: unknown): PublicFailure {
  const cause = (error as { cause?: unknown } | undefined)?.cause ?? error;
  if (!(cause instanceof FileTransferError)) return 'other';
  switch (cause.code) {
    case 'notFound': case 'expired': case 'rateLimited': case 'unavailable': return cause.code;
    default: return 'other';
  }
}

/**
 * The personal link of a transfer — `/t/:token` (short), or `/public/file-transfer/:token` for links of
 * older transfers (spec 1.115 §4.2). Works without
 * login and without App Check: it talks only to the public link API (`publicView`,
 * `publicFileUrl`), where the token in the path is the credential. No store (nothing here needs
 * the signed-in user), so the page does not wait for or depend on any member data.
 *
 * A password-protected transfer: the GET answers only sender and expiry (no message, no file
 * names), the page asks for the password first, then loads the full view with
 * `publicViewWithPassword` and keeps the password in memory (never stored) for the file POSTs.
 *
 * States: loading, the password prompt (if any), the transfer, «abgelaufen» (410), unknown link
 * (404), too many attempts (429), service down (503) or a generic failure.
 */
@Component({
  selector: 'okr-file-transfer-public-page',
  standalone: true,
  imports: [
    FileTransferCard, Spinner, EmptyList, PasswordInput,
    IonHeader, IonToolbar, IonTitle, IonContent, IonCard, IonCardHeader, IonCardTitle, IonCardSubtitle, IonCardContent, IonNote,
    IonButton,
  ],
  styles: [`
    .player { padding: 0 16px 16px 16px; }
    video { width: 100%; max-height: 70vh; background: black; border-radius: 8px; }
    .error { display: block; padding-top: 8px; color: var(--ion-color-danger); }
    @media (width <= 600px) { ion-card { margin: 5px; } }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-title>{{ i18n.card_title() }}</ion-title>
      </ion-toolbar>
    </ion-header>
    <ion-content>
      @if (viewResource.isLoading()) {
        <okr-spinner />
      } @else if (failure(); as failure) {
        @if (failure === 'expired') {
          <okr-file-transfer-card [expired]="true" />
        } @else {
          <okr-empty-list [message]="failureText(failure)" />
        }
      } @else if (locked(); as locked) {
        <ion-card>
          <ion-card-header>
            <ion-card-title>{{ fromText(locked) }}</ion-card-title>
            <ion-card-subtitle>{{ expiresText(locked) }}</ion-card-subtitle>
          </ion-card-header>
          <ion-card-content>
            <ion-note>{{ i18n.public_passwordText() }} {{ i18n.public_lockedText() }}</ion-note>
            <okr-password-input [(value)]="password" [i18n]="passwordI18n()" [copyable]="false" (keyup.enter)="unlock()" />
            @if (passwordError()) {
              <ion-note class="error">{{ passwordError() }}</ion-note>
            }
            <ion-button expand="block" [disabled]="unlocking()" (click)="unlock()">{{ i18n.public_unlock() }}</ion-button>
          </ion-card-content>
        </ion-card>
      } @else if (view(); as view) {
        <okr-file-transfer-card [transferKey]="view.transferKey" [view]="view" (open)="onOpen($event)" />
        @if (video(); as video) {
          <div class="player">
            <video [src]="video.url" controls autoplay playsinline [attr.aria-label]="video.name"></video>
          </div>
        }
        @if (openError()) {
          <okr-empty-list [message]="openError()" />
        }
      }
    </ion-content>
  `,
})
export class FileTransferPublicPage {
  private readonly fileTransferService = inject(FileTransferService);
  protected readonly i18n = inject(I18nService).translateAll(FILE_TRANSFER_I18N_KEYS) as FileTransferI18n;

  // route param (withComponentInputBinding); '' when unbound
  public readonly token = input('');

  /** in memory only; sent with every file POST of a password-protected transfer */
  protected readonly password = signal('');
  /** the full view after a right password (the GET answered only the locked view) */
  private readonly unlocked = signal<FileTransferView | undefined>(undefined);
  protected readonly unlocking = signal(false);
  protected readonly passwordError = signal('');
  protected readonly openError = signal('');
  protected readonly video = signal<{ url: string; name: string } | undefined>(undefined);
  /** set when opening a file reports the link as gone after the page had loaded */
  private readonly lateFailure = signal<PublicFailure | undefined>(undefined);

  protected readonly viewResource = rxResource({
    params: () => ({ token: this.token() ?? '' }),
    stream: ({ params }) => params.token ? from(this.fileTransferService.publicView(params.token)) : of(undefined),
  });

  // value() throws while the resource is in error state — read it only when there is one
  private readonly fetched = computed(() => this.viewResource.hasValue() ? this.viewResource.value() : undefined);
  /** the locked view of a password-protected transfer, until the password was right */
  protected readonly locked = computed(() => {
    const fetched = this.fetched();
    return fetched?.needsPassword && !this.unlocked() ? fetched : undefined;
  });
  protected readonly view = computed(() => this.unlocked() ?? (this.locked() ? undefined : this.fetched()));
  protected readonly failure = computed<PublicFailure | undefined>(() => {
    if (this.lateFailure()) return this.lateFailure();
    const error = this.viewResource.error();
    if (error) return toFailure(error);
    return this.token() ? undefined : 'notFound';
  });

  protected readonly passwordI18n = computed<PasswordInputI18n>(() => ({
    name: 'password',
    label: this.i18n.password_label(),
    placeholder: this.i18n.public_passwordPlaceholder(),
  }));

  protected fromText(view: FileTransferView): string {
    return fill(this.i18n.card_from(), { name: view.senderName });
  }

  protected expiresText(view: FileTransferView): string {
    return fill(this.i18n.card_expires(), { date: formatFileTransferExpiry(view.expiresAt) });
  }

  /** Sends the password once; on success the full view replaces the locked one. */
  protected async unlock(): Promise<void> {
    if (this.unlocking()) return;
    this.passwordError.set('');
    this.openError.set('');
    const password = this.password().trim();
    if (!password) {
      this.passwordError.set(this.i18n.public_wrongPassword());
      return;
    }
    this.unlocking.set(true);
    try {
      this.unlocked.set(await this.fileTransferService.publicViewWithPassword(this.token(), password));
    } catch (error) {
      const code = error instanceof FileTransferError ? error.code : '';
      if (code === 'wrongPassword') this.passwordError.set(this.i18n.public_wrongPassword());
      else if (code === 'notFound' || code === 'expired') this.lateFailure.set(code);
      else {
        const failure = toFailure(error);
        this.passwordError.set(failure === 'rateLimited' || failure === 'unavailable' ? this.failureText(failure) : this.i18n.failure_generic());
      }
    } finally {
      this.unlocking.set(false);
    }
  }

  protected failureText(failure: PublicFailure): string {
    switch (failure) {
      case 'notFound': return this.i18n.public_notFound();
      case 'rateLimited': return this.i18n.public_rateLimited();
      case 'unavailable': return this.i18n.public_unavailable();
      case 'expired': return this.i18n.card_expired();
      default: return this.i18n.failure_generic();
    }
  }

  protected async onOpen(event: FileTransferOpenEvent): Promise<void> {
    const view = this.view();
    if (!view) return;
    this.passwordError.set('');
    this.openError.set('');
    const password = this.password().trim();
    try {
      const outcome = await openFileTransferFile(view, event, (index, disposition) =>
        this.fileTransferService.publicFileUrl(this.token(), index, disposition, view.needsPassword ? password : undefined));
      if (outcome.kind === 'video') this.video.set({ url: outcome.url, name: outcome.name });
    } catch (error) {
      const code = error instanceof FileTransferError ? error.code : '';
      if (code === 'wrongPassword') {
        // the password changed under us (cannot after unlock) — back to the prompt
        this.unlocked.set(undefined);
        this.passwordError.set(this.i18n.public_wrongPassword());
      } else if (code === 'notFound' || code === 'expired') {
        this.lateFailure.set(code);
      } else {
        const failure = toFailure(error);
        this.openError.set(failure === 'rateLimited' || failure === 'unavailable' ? this.failureText(failure) : this.i18n.failure_generic());
      }
    }
  }
}
