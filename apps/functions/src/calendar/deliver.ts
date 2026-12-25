// apps/functions/src/calendar/deliver.ts
//
// Calendar notifications over the RECIPIENT'S chosen channels (spec 1.73 §2).
//
// The choice is made per source (spec 1.241, the push payload's `source`) and holds 'email' and/or
// 'chat'. For calendar notifications 'chat' — labelled «In-App-Benachrichtigung» — means an FCM push
// that opens the event; the workflow engine keeps its bot DM for the same value, because a workflow
// message has no page to open.
//
// A person is not an account: only the account whose tenants[] holds the event's tenant counts.
// No account there → nothing, the deep link would lead nowhere. The one exception is an
// invitation (`emailWithoutAccount`): its email carries signed answer links that work without
// logging in, so a person without an account still gets it — by email, the only channel they have.
//
// Email is queued on the workflow outbox, which already holds the mail secrets and picks the
// tenant's provider and sender. ruleKey `calevent:<okey>` keeps it out of any workflow rule's count.

import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { DeliveryChannel } from '@okr/shared-models';
import { DateFormat, NotificationPrefs, getTodayStr, notificationChannels } from '@okr/shared-util-core';

import { PushPayload, PushSource, appNameFor, pushToPersons, selectUserDocs } from '../srv/push';
import { createFirestoreDeps } from '../workflow/firestore-deps';
import { MailAttachment, OutboxDoc, WorkflowOutboxCollection, attachmentPayload } from '../workflow/outbox';
import { Brand } from './mail';
import { caleventDeepLink } from './recipients';

export type { MailAttachment };

export interface ChannelChoice { push: boolean; email: boolean }

export function pickChannels(doc: NotificationPrefs, source: PushSource): ChannelChoice {
  if (source === 'security') return { push: true, email: true };
  const channels = notificationChannels(doc, source);
  return { push: channels.includes(DeliveryChannel.Chat), email: channels.includes(DeliveryChannel.Email) };
}

/** A raw `users` doc, so the notification fields sit at its top level. */
export interface AccountDoc extends NotificationPrefs { uid: string; tenants?: string[]; isArchived?: boolean }

/**
 * Each account of the person in the tenant is judged by its own settings; a channel any of them wants
 * is used (`pushToPersons` then drops the devices of the accounts that do not want it).
 */
export function accountChannels(accounts: AccountDoc[], tenantId: string, source: PushSource): ChannelChoice | undefined {
  const choices = (selectUserDocs(accounts, tenantId) as AccountDoc[]).map((account) => pickChannels(account, source));
  if (choices.length === 0) return undefined;
  return { push: choices.some((c) => c.push), email: choices.some((c) => c.email) };
}

/**
 * The channels for one person. With an account in the tenant, the account's own choice. Without
 * one, email only — and only when the caller allows it (invitations, see the header).
 */
export function recipientChannels(accounts: AccountDoc[], tenantId: string, source: PushSource, emailWithoutAccount = false): ChannelChoice | undefined {
  return accountChannels(accounts, tenantId, source) ?? (emailWithoutAccount ? { push: false, email: true } : undefined);
}

/**
 * Security notices (spec 1.196: new vault keys, a recovery opened or closed; spec 1.241) cannot be
 * switched off: push and email, always. Without an account in the tenant there is still nobody to tell.
 */
export function securityChannels(choice: ChannelChoice | undefined): ChannelChoice | undefined {
  return choice ? { push: true, email: true } : undefined;
}

export interface TenantLinks { appName: string; appUrl: string; brandColor: string; logoUrl: string }

const IMGIX_BASE = 'https://bkaiser.imgix.net';

/**
 * The banner logo: `logo-maskable.png`, which `pnpm logo:gen` writes beside the master that
 * `logoUrl` names (see the logo skill). It is a raster — a mail cannot show the SVG master, and
 * imgix does not rasterize SVG. It can still be transparent, so the banner sets it on a white tile. 96 px for a 48 px
 * slot (retina). '' when `logoUrl` carries no directory.
 * Same derivation as toGeneratedMasterRaster in libs/profile/util (not importable here).
 */
export function bannerLogoUrl(configLogoUrl: string | undefined): string {
  const path = (configLogoUrl ?? '').split('?')[0].trim().replace(/^\/+/, '');
  const slash = path.lastIndexOf('/');
  if (slash <= 0) return '';
  // the trailing empty `auto=` keeps imgix from turning the PNG into a JPEG
  return `${IMGIX_BASE}/${path.slice(0, slash)}/logo-maskable.png?w=96&h=96&fm=png&auto=`;
}

export async function tenantLinks(tenantId: string): Promise<TenantLinks> {
  const cfg = (await getFirestore().collection('app-config').doc(tenantId).get()).data();
  const domain = String(cfg?.['appDomain'] ?? '').replace(/\/+$/, '');
  return {
    appName: await appNameFor(tenantId),
    appUrl: domain ? `https://${domain}` : '',
    brandColor: String(cfg?.['brandColor'] ?? ''),
    logoUrl: bannerLogoUrl(cfg?.['logoUrl'] as string | undefined),
  };
}

/** The banner part of the tenant links, for the mail and page builders. */
export function brandOf(links: TenantLinks): Brand {
  return { appName: links.appName, brandColor: links.brandColor, logoUrl: links.logoUrl };
}

export const NO_TENANT_LINKS: TenantLinks = { appName: '', appUrl: '', brandColor: '', logoUrl: '' };

export function eventUrl(links: TenantLinks, caleventKey: string): string {
  return `${links.appUrl}${caleventDeepLink(caleventKey)}`;
}

export interface NotifyRequest {
  personKeys: string[];
  tenantId: string;
  push: PushPayload;
  /** Built per recipient, because the invitation links are personal. */
  email: (personKey: string) => { subject: string; html: string; attachment?: MailAttachment };
  /** Outbox ruleKey, `calevent:<okey>`. */
  ruleKey: string;
  /** true: a person without an account in the tenant is still emailed (invitations only). */
  emailWithoutAccount?: boolean;
  /** true: a security notice — push and email whatever the person chose (`securityChannels`); `push.source` is then 'security'. */
  security?: boolean;
  context: string;
}

export async function notifyPersons(req: NotifyRequest): Promise<{ pushed: number; mailed: number }> {
  const db = getFirestore();
  const deps = createFirestoreDeps();
  const pushKeys: string[] = [];
  let mailed = 0;
  const day = getTodayStr(DateFormat.StoreDate);

  await Promise.all([...new Set(req.personKeys)].filter(Boolean).map(async (personKey) => {
    try {
      const snap = await db.collection('users').where('personKey', '==', personKey).get();
      const chosen = recipientChannels(snap.docs.map((d) => ({ uid: d.id, ...d.data() })), req.tenantId, req.push.source, req.emailWithoutAccount);
      const choice = req.security ? securityChannels(chosen) : chosen;
      if (!choice) return;
      if (choice.push) pushKeys.push(personKey);
      if (!choice.email) return;
      const to = await deps.emailFor(personKey, req.tenantId);
      if (!to) return;
      const { subject, html, attachment } = req.email(personKey);
      const doc: OutboxDoc = {
        tenants: [req.tenantId], kind: 'sendEmail', ruleKey: req.ruleKey, day, state: 'pending',
        payload: { to, subject, body: html, template: '', ...attachmentPayload(attachment) },
      };
      await db.collection(WorkflowOutboxCollection).add(doc);
      mailed += 1;
    } catch (err) {
      // one recipient failing never stops the others; no address in the log
      logger.warn(`${req.context}: delivery to one recipient failed:`, err);
    }
  }));

  if (pushKeys.length > 0) {
    try {
      await pushToPersons(pushKeys, req.push, req.context);
    } catch (err) {
      logger.warn(`${req.context}: push failed:`, err);
    }
  }
  logger.info(`${req.context}: ${pushKeys.length} push recipient(s), ${mailed} email(s) queued (${req.ruleKey})`);
  return { pushed: pushKeys.length, mailed };
}
