/**
 * Wire types of the callables `extractWebAddress` and `fetchWebImage` (spec 1.230 §4). The Cloud Functions import them as
 * types only. Every date is a complete StoreDate (YYYYMMDD) or ''.
 */

/** Why a website could not be read; travels as `details.reason` of the HttpsError. */
export type ExtractErrorCode = 'invalid' | 'notFound' | 'unavailable' | 'gone' | 'insecure' | 'refused' | 'noText' | 'failed';

export type ExtractedChannel = 'email' | 'phone' | 'postal' | 'web';

export interface ExtractedAddress {
  channel: ExtractedChannel;
  /** the email, phone number or URL; '' for postal */
  value: string;
  streetName: string;
  streetNumber: string;
  zipCode: string;
  city: string;
  /** ISO 3166-1 alpha-2, upper case */
  countryCode: string;
}

/** An organisation the person works for or belongs to. */
export interface ExtractedOrgLink { orgName: string; role: string; from: string }

export interface ExtractedRelative { firstName: string; lastName: string; relation: string }

/** A person listed on the website of an organisation. */
export interface ExtractedPerson {
  firstName: string;
  lastName: string;
  /** function in the organisation, '' when none is named */
  role: string;
  /** named as a member, without a function */
  isMember: boolean;
  dateOfBirth: string;
  addresses: ExtractedAddress[];
  summary: string;
  imageUrls: string[];
}

export interface WebExtraction {
  sourceUrl: string;
  /** the new address after a permanent redirect, else '' */
  movedTo: string;
  /** date of birth (person) or of foundation (org) */
  date: string;
  addresses: ExtractedAddress[];
  summary: string;
  /** portrait or logo candidates, best first */
  imageUrls: string[];
  /** person only */
  work: ExtractedOrgLink[];
  /** person only */
  memberships: ExtractedOrgLink[];
  /** person only */
  relatives: ExtractedRelative[];
  /** org only */
  persons: ExtractedPerson[];
  /** how many listed persons were left out beyond the maximum */
  personsCut: number;
}

export interface ExtractWebAddressRequest { addressKey: string }
/** `imageSignatures`: per image URL the proof that fetchWebImage asks for. `withoutAi` is set when only links and structured data were read. */
export interface ExtractWebAddressResponse extends WebExtraction { imageSignatures: Record<string, string>; withoutAi?: boolean }
export interface FetchWebImageRequest { addressKey: string; imageUrl: string; signature: string }
export interface FetchWebImageResponse { mimeType: 'image/jpeg' | 'image/png' | 'image/webp'; base64: string }
