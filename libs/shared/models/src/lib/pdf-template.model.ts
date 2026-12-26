import { DEFAULT_INDEX, DEFAULT_KEY, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_TENANTS } from '@okr/shared-constants';

import { OkrModel } from './base.model';
import type { ContractType } from './contract.model';
import type { Field } from './form-definition.model';

export const TemplateCollection = 'templates';
export const TemplateVersionSubcollection = 'versions';
export const DocGenerationCollection = 'docGenerations';

export type TemplateStatus = 'draft' | 'published' | 'archived';
export type TemplateOutputFormat = 'pdf' | 'docx' | 'html';
export type TemplateCategory = 'invoice' | 'expense' | 'report' | 'dunning' | 'contract' | 'confirmation' | 'other';
export type TemplateLanguage = 'de' | 'fr' | 'it' | 'en';
/**
 * What a template document is for. 'pdf' is the original kind (invoices, reports, ...);
 * 'emailLayout' wraps a mail body (header/footer); 'emailText' is the text of one mail;
 * 'footer' is a footer shared by email layouts and the travel journal's guest view (spec 1.243).
 * Legacy docs have no `kind`: every reader coalesces with `kind ?? 'pdf'`.
 */
export type TemplateKind = 'pdf' | 'emailLayout' | 'emailText' | 'footer';
/**
 * Which email layout a send uses: `standard`, `plain`, or the document id of an emailLayout template
 * (spec 1.145 §9). The server reads a malformed value as `standard` and refuses a key it cannot use.
 */
export type EmailLayoutChoice = 'standard' | 'plain' | (string & {});
/** The two fixed layouts, always offered first. */
export const LAYOUT_CHOICES: readonly EmailLayoutChoice[] = ['standard', 'plain'];
export type DocGenerationStatus = 'success' | 'failed';
/** Which side of the window envelope shows the recipient address; 'none' = no envelope. */
export type TemplateAddressWindow = 'none' | 'left' | 'right';

/** Template document ids of the email templates the renderer looks up. */
export const EmailLayoutKey = 'email-layout';
export const EmailPlainLayoutKey = 'email-layout-plain';
export const EmailTextPasswordResetKey = 'email-text-password-reset';

export interface TemplateAssetRef {
  key: string;
  storagePath: string;
  mimeType: string;
}

export class TemplateModel implements OkrModel {
  public okey = DEFAULT_KEY;
  public tenants: string[] = DEFAULT_TENANTS;
  public isArchived = false;
  public index = DEFAULT_INDEX;

  public name = DEFAULT_NAME;
  public description = DEFAULT_NOTES;
  public kind: TemplateKind = 'pdf';  // legacy docs lack it: read as `kind ?? 'pdf'`
  public category: TemplateCategory = 'other';
  public language: TemplateLanguage = 'de';
  public currentVersion = 0;
  public draftVersion: number | undefined = undefined;
  public status: TemplateStatus = 'draft';
  public defaultOutputFormat: TemplateOutputFormat = 'pdf';
  public defaultFormat = 'A4';
  public defaultOrientation: 'portrait' | 'landscape' = 'portrait';
  public sampleData = '{}';   // JSON string
  public payloadSchema = '';  // JSON schema string (optional)
  public attachQrSlip = false;       // append a QR payment slip as a second page
  public qrSlipWithAmount = false;   // fill the slip amount from payload.amount
  public payeeOrgId = '';            // org whose IBAN/address is the payee/sender; '' = tenant's default org
  public addressWindow: TemplateAddressWindow = 'none'; // envelope window; the editor preview outlines it on page 1
  /** emailLayout only: the layout's width on a desktop in px, 500 (normal) or 700 (wide); legacy docs lack it: read via `mailLayoutWidth` */
  public mailWidth = 500;
  public footerKey = '';             // FK -> templates (kind 'footer'); emailLayout only, '' = none
  public contractType?: ContractType; // preset of the contract type in the document wizard (spec 1.246)

  public createdAt = '';
  public createdBy = '';
  public updatedAt = '';
  public updatedBy = '';

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

/** Immutable content snapshot of one template version stored as a subcollection document. */
export class TemplateVersionModel {
  public okey = DEFAULT_KEY;  // string representation of version number

  public version = 1;
  public html = '';
  public css = '';
  public subject = '';  // email kinds only; legacy versions lack it
  public text = '';     // email kinds only: plain-text half; legacy versions lack it
  public partials: Record<string, string> = {};
  public assets: TemplateAssetRef[] = [];
  public fields?: Field[];  // form fields of the document wizard (spec 1.246); no default: Firestore refuses undefined
  public status: TemplateStatus = 'draft';
  public changelog = '';
  public publishedAt = '';
  public publishedBy = '';
  public createdAt = '';
  public createdBy = '';
}

export class DocGenerationModel implements OkrModel {
  public okey = DEFAULT_KEY;
  public tenants: string[] = DEFAULT_TENANTS;
  public isArchived = false;
  public index = DEFAULT_INDEX;

  public userId = '';
  public templateId = '';
  public templateVersion = 0;
  public outputFormat: TemplateOutputFormat = 'pdf';
  public status: DocGenerationStatus = 'success';
  public errorMessage = '';
  public storagePath = '';
  public filename = '';
  public sizeBytes = 0;
  public durationMs = 0;
  public entityType = '';
  public entityId = '';

  public createdAt = '';

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}
