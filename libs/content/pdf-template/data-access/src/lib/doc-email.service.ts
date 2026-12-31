// libs/content/pdf-template/data-access/src/lib/doc-email.service.ts
import { inject, Injectable } from '@angular/core';
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';
import { Observable } from 'rxjs';

import { ENV, activeFirebaseApp } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import type { EmailLayoutChoice, PostOptions } from '@okr/shared-models';
import type { MailingHousehold, MailingRecipientChannels } from '@okr/shared-util-core';
import type { MailingDeliveries } from '@okr/content-pdf-template-util';

/** A user-picked file attached inline (base64) to the email. */
export interface InlineAttachment {
  filename: string;
  contentBase64: string;
  contentType: string;
}

/** Queue of server-side bulk sends, performed by the `onMailJob` Cloud Function (spec 2.96 §7). */
export const MailJobCollection = 'mailJobs';

/** The job document as this client cares about it — the send state written back by the function. */
export interface MailJobStatus {
  state?: 'pending' | 'sending' | 'sent' | 'failed';
  blocksSent?: number;
  blocksTotal?: number;
  error?: string;
  /** A personal send (answer links): class and status of the first failed mail, never its message. */
  errorCode?: string;
}

export interface SendDocumentByEmailRequest {
  to: string[];
  cc?: string[];
  bcc?: string[];
  /** Optional sender; when omitted the CF uses the app's verified sender address. */
  from?: string;
  subject: string;
  /** The message body (HTML from the editor); the server wraps it in `layout`. */
  body: string;
  layout: EmailLayoutChoice;
  /** Storage path of the generated document to attach (resolved server-side). */
  storagePath: string;
  /** Filename to use for the attachment. */
  filename: string;
  /** What the mail names as «Beilage»; without it, `filename`. */
  attachmentName?: string;
  /** «Liebe Anna» for the template's `{{greeting}}`; only a mail to a single address, never a queued bulk send. */
  greeting?: string;
  /** «2026» for the template's `{{receiptYear}}`: the year of the attached receipt; never a queued bulk send. */
  receiptYear?: string;
  /** Additional user-picked files attached inline. */
  extraAttachments?: InlineAttachment[];
  /** Tenant the job belongs to — required for a queued bulk send. */
  tenantId?: string;
}

/** A Versand as `sendMailing` takes it (spec 1.145 §10): the content plus who gets it on which delivery type. */
export interface SendMailingRequest {
  tenantId: string;
  /** a group admin's Versand: the server checks the recipients against this group */
  groupKey?: string;
  subject: string;
  /**
   * The content HTML, unless `pageKey` is given. A page send leaves it out entirely: a server released before
   * 1.172 then refuses with «body is required» instead of mass-sending an empty mail (it ignores `pageKey`).
   */
  body?: string;
  layout: EmailLayoutChoice;
  from?: string;
  to: string[];
  cc: string[];
  storagePath?: string;
  filename?: string;
  extraAttachments: InlineAttachment[];
  deliveries: { personKey: string; channels: string[] }[];
  /** events whose personal answer link the server mails to every E-Mail recipient; never with groupKey */
  caleventKeys?: string[];
  /** «Versand nur via E-Mail» with «Anzeige im Dashboard»: the E-Mail recipients also find it on their dashboard */
  dashboard?: boolean;
  /** the letters end with the events, each with a QR code of the recipient's answer link */
  letterQrCodes?: boolean;
  /** «Per Pingen senden»: the quote the sender saw (`quoteMailingLetters`); the server recomputes and verifies it */
  post?: { via: 'pingen'; options: PostOptions; token: string; issuedAt: number };
  /** the mail page (`mailPages/{pageKey}`) the content is rendered from, instead of `body` */
  pageKey?: string;
  /** a mail page Versand also publishes a web version of the mail */
  webVersion?: boolean;
}

/** The Versand as the quote needs it: the content the letters are made of, and who gets one. */
export type QuoteMailingRequest = Pick<SendMailingRequest, 'tenantId' | 'groupKey' | 'subject' | 'storagePath' | 'filename' | 'extraAttachments' | 'caleventKeys' | 'letterQrCodes'> & {
  /** the personKeys ticked for Post */
  postKeys: string[];
  options: PostOptions;
  /** the content HTML, unless `pageKey` is given */
  body?: string;
  /** a mail page (1.172): the server prices its rendered HTML, so the quote matches what the send charges */
  pageKey?: string;
};

/** The price of a Versand by post, as `quoteMailingLetters` answers it (all amounts in Rappen). */
export interface PostQuote {
  pingenAvailable: true;
  /** the time the token was signed; hand it back in `post.issuedAt` */
  issuedAt: number;
  letters: number;
  abroad: number;
  missing: number;
  pagesPerLetter: number;
  pages: number;
  total: number;
  /** Rappen per letter and per page, as the server prices them; 0 without a letter */
  perUnit: number;
  perPage: number;
  balance: number;
  sufficient: boolean;
  token: string;
}

/**
 * `quoteMailingLetters`' other answer (spec 1.150 §10): the tenant has no prepaid credit, or the caller may not send
 * by post. Not an error: only the PDF download is offered.
 */
export interface PingenUnavailable {
  pingenAvailable: false;
}

export type PostQuoteResult = PostQuote | PingenUnavailable;

/** The state of a Versand's letters, as `getMailingLetters` reports it. */
export interface MailingLetters {
  state: 'none' | 'pending' | 'ready' | 'failed' | 'expired';
  url?: string;
  count?: number;
  /** Post recipients without a postal address, left out */
  missing?: number;
}

/** What the `renderEmailPreview` callable gets for a composer body. */
export interface RenderPreviewRequest {
  /** the content HTML, unless `pageKey` is given */
  body?: string;
  /** a mail page (1.172): the server renders it; wins over `body` */
  pageKey?: string;
  layout: EmailLayoutChoice;
  attachmentName?: string;
  /** «Liebe Anna» for the template's `{{greeting}}`; only with `body` */
  greeting?: string;
  /** «2026» for the template's `{{receiptYear}}`; only with `body` */
  receiptYear?: string;
  /** the events of a Versand with answer links, to show the link block in the preview */
  answerEvents?: { name: string; when: string }[];
  /** a newsletter's Versand: the preview shows its unsubscribe line as an inactive sample (spec 1.176 §8.4) */
  groupKey?: string;
  /** a mail page Versand that offers a web version: the preview shows «Im Browser ansehen» as an inactive sample */
  webVersion?: boolean;
}

/**
 * «Testmail senden» (spec 1.176 §8.4): the Versand as `sendMailing` takes it, without recipients. The server sends it to the address of
 * the caller's own account only, with «[Test]» before the subject; it creates no mailing.
 */
export type SendTestMailingRequest = Pick<SendMailingRequest, 'tenantId' | 'groupKey' | 'subject' | 'layout' | 'from' | 'webVersion' | 'caleventKeys'
  | 'storagePath' | 'filename' | 'extraAttachments'> & { pageKey: string };

/** A mail as the server renders it: the composer's message, or a template version with sample data. */
export interface RenderedPreview {
  subject: string;
  html: string;
  text: string;
}

/**
 * Sends a generated document by email via the existing `sendEmail` Cloud Function.
 * The PDF is referenced by its Storage path; the function downloads and attaches it.
 */
@Injectable({ providedIn: 'root' })
export class DocEmailService {
  private readonly env = inject(ENV);
  private readonly firestoreService = inject(FirestoreService);

  private get functions() {
    const fns = getFunctions(activeFirebaseApp(), 'europe-west6');
    if (this.env.useEmulators) {
      try { connectFunctionsEmulator(fns, 'localhost', 5001); } catch { /* already connected */ }
    }
    return fns;
  }

  /**
   * Sends a single mail (no bcc list) straight through the `sendEmail` callable, so the caller
   * gets the provider error synchronously. Bulk sends go through `queueBulkEmail` instead.
   */
  public async sendDocumentByEmail(req: SendDocumentByEmailRequest): Promise<void> {
    const callable = httpsCallable(this.functions, 'sendEmail');
    await callable({
      to: req.to,
      cc: req.cc ?? [],
      bcc: req.bcc ?? [],
      ...(req.from ? { from: req.from } : {}),
      subject: req.subject,
      ...this.contentFields(req),
      ...(req.greeting ? { greeting: req.greeting } : {}),
      ...(req.receiptYear ? { receiptYear: req.receiptYear } : {}),
      appId: this.env.appId,
      attachments: this.attachmentRefs(req),
    });
  }

  /**
   * Queues a bulk send: one job document, performed block by block by the `onMailJob` trigger.
   * The browser tab may be closed the moment this resolves — watch `mailJob(key)` for progress.
   *
   * @returns the job document key, or undefined when the write failed
   */
  public async queueBulkEmail(req: SendDocumentByEmailRequest): Promise<string | undefined> {
    return this.firestoreService.createObject(MailJobCollection, '', {
      tenants: [req.tenantId ?? this.env.tenantId],
      to: req.to,
      cc: req.cc ?? [],
      bcc: req.bcc ?? [],
      ...(req.from ? { from: req.from } : {}),
      subject: req.subject,
      ...this.contentFields(req),
      attachments: this.attachmentRefs(req),
      state: 'pending',
    });
  }

  /** Live state of a queued bulk send. */
  public mailJob(key: string | undefined): Observable<MailJobStatus | undefined> {
    return this.firestoreService.readObject<MailJobStatus>(MailJobCollection, key);
  }

  /**
   * The mail as the server will render it (same renderer as the send), for the composer's preview.
   * Rejects when the server cannot render it; the caller decides what to tell the user.
   */
  public async renderPreview(req: RenderPreviewRequest): Promise<RenderedPreview> {
    const callable = httpsCallable<RenderPreviewRequest & { appId: string }, RenderedPreview>(
      this.functions, 'renderEmailPreview');
    const { data } = await callable({
      appId: this.env.appId,
      ...(req.pageKey ? { pageKey: req.pageKey } : {}),
      ...(req.body !== undefined ? { body: req.body } : {}),
      layout: req.layout,
      ...(req.attachmentName ? { attachmentName: req.attachmentName } : {}),
      ...(req.greeting ? { greeting: req.greeting } : {}),
      ...(req.receiptYear ? { receiptYear: req.receiptYear } : {}),
      ...(req.answerEvents?.length ? { answerEvents: req.answerEvents } : {}),
      ...(req.groupKey ? { groupKey: req.groupKey } : {}),
      ...(req.webVersion !== undefined ? { webVersion: req.webVersion } : {}),
    });
    return data;
  }

  /**
   * Sends the Versand once to the caller (spec 1.176 §8.4). Rejects with the server's refusal: `no-address`, `impersonated`, `provider`,
   * or one of the page (`mailPageRefusalKey`), the block at fault in `details.blockId`.
   */
  public async sendTestMailing(req: SendTestMailingRequest): Promise<void> {
    const callable = httpsCallable<SendTestMailingRequest, { sent: true }>(this.functions, 'sendTestMailing');
    await callable(req);
  }

  /**
   * A saved version of an email template, rendered by the server with the template's sample data.
   * The renderer reads the version from Firestore, so it must be saved before this is called.
   * Rejects when the server cannot render it; the caller decides what to tell the user.
   */
  public async renderTemplatePreview(templateKey: string, version: number): Promise<RenderedPreview> {
    const callable = httpsCallable<{ appId: string; templateKey: string; version: number }, RenderedPreview>(
      this.functions, 'renderEmailPreview');
    const { data } = await callable({ appId: this.env.appId, templateKey, version });
    return data;
  }

  /** Turns the public web version of a sent Versand off: the server deletes the snapshot and the token. */
  public async setMailingWebVersion(tenantId: string, mailingKey: string): Promise<void> {
    const callable = httpsCallable<{ tenantId: string; mailingKey: string; on: boolean }, unknown>(
      this.functions, 'setMailingWebVersion');
    await callable({ tenantId, mailingKey, on: false });
  }

  /**
   * The Zustellung table of a Versand (spec 1.145 §5): per person, the possible delivery types and the
   * profile's choice. A group admin passes `groupKey` and only learns about the group's members.
   */
  public async getMailingRecipients(tenantId: string, personKeys: string[], groupKey?: string): Promise<{ recipients: MailingRecipientChannels[]; households: MailingHousehold[] }> {
    const callable = httpsCallable<{ tenantId: string; personKeys: string[]; groupKey?: string }, { recipients: MailingRecipientChannels[]; households?: MailingHousehold[] }>(
      this.functions, 'getMailingRecipients');
    const { data } = await callable({ tenantId, personKeys, ...(groupKey ? { groupKey } : {}) });
    // an older function answers without households: nothing is combined
    return { recipients: data.recipients, households: data.households ?? [] };
  }

  /**
   * Starts a Versand. The server checks the sender, stores the files and fans the send out by delivery
   * type; the tab may close as soon as this resolves. Rejects with the server's message on a refusal.
   */
  public async sendMailing(req: SendMailingRequest): Promise<string> {
    const callable = httpsCallable<SendMailingRequest, { mailingKey: string }>(this.functions, 'sendMailing');
    const { data } = await callable(req);
    return data.mailingKey;
  }

  /** Admin only: stores the tenant's default letter options (`AppConfig.post*`). */
  public async setPostDefaults(tenantId: string, options: PostOptions): Promise<void> {
    const callable = httpsCallable<{ tenantId: string; options: PostOptions }, { ok: true }>(this.functions, 'setPostDefaults');
    await callable({ tenantId, options });
  }

  /** What a Versand by post would cost, and the signed token `sendMailing` verifies. The request is the Versand's, without `post`. */
  public async quoteMailingLetters(req: QuoteMailingRequest): Promise<PostQuoteResult> {
    const callable = httpsCallable<typeof req, PostQuoteResult>(this.functions, 'quoteMailingLetters');
    const { data } = await callable(req);
    return data;
  }

  /**
   * The Post part of a Versand (spec 1.145 P3): `pending` while the server builds the letters, `ready`
   * with a 10-minute download URL, or `failed` / `expired` / `none`.
   */
  public async getMailingLetters(mailingKey: string): Promise<MailingLetters> {
    const callable = httpsCallable<{ mailingKey: string }, MailingLetters>(this.functions, 'getMailingLetters');
    const { data } = await callable({ mailingKey });
    return data;
  }

  /**
   * What the mail server reported for each E-Mail of a Versand (Mailtrap events, kept 30 days). Recipients
   * come back by personKey; an address only for the Versand's own To/Cc/sender.
   */
  public async getMailingDeliveries(mailingKey: string): Promise<MailingDeliveries> {
    const callable = httpsCallable<{ mailingKey: string }, MailingDeliveries>(this.functions, 'getMailingDeliveries');
    const { data } = await callable({ mailingKey });
    return data;
  }

  /** The three content fields every send path hands to the server, which composes the final mail. */
  private contentFields(req: SendDocumentByEmailRequest) {
    const attachmentName = req.attachmentName || req.filename;
    return {
      body: req.body,
      layout: req.layout,
      ...(attachmentName ? { attachmentName } : {}),
    };
  }

  /** The generated document (if any) plus the user-picked files, in the CF's reference format. */
  private attachmentRefs(req: SendDocumentByEmailRequest) {
    return [
      ...(req.storagePath ? [{ storagePath: req.storagePath, filename: req.filename }] : []),
      ...(req.extraAttachments ?? []),
    ];
  }
}
