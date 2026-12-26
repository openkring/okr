import { DEFAULT_INDEX, DEFAULT_KEY, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_TAGS, DEFAULT_TENANTS } from '@okr/shared-constants';
import { NamedModel, OkrModel, SearchableModel, TaggedModel } from './base.model';
import { AvatarInfo } from './avatar-info';
import type { DocumentModel } from './document.model';
import { MoneyModel } from './money.model';

/**
 * A contract = one dossier: parties, terms, deadlines and its files
 * (planning/specs/2026-06-17-spec-vertragsverwaltung.md §2–§3).
 * Annexes and amendments are FILES of the dossier (documents[]), not child contracts.
 */
export type ContractType =
  | 'loan' | 'mortgage' | 'partnerContract' | 'mandate' | 'workContract' | 'lease'
  | 'employment' | 'purchase' | 'nda' | 'license' | 'serviceAgreement' | 'other' | 'insurance' | 'subscription';
export const CONTRACT_TYPES: ContractType[] = [
  'loan', 'mortgage', 'partnerContract', 'mandate', 'workContract', 'lease',
  'employment', 'purchase', 'nda', 'license', 'serviceAgreement', 'insurance', 'subscription', 'other',
];

export type ContractState = 'draft' | 'negotiating' | 'active' | 'noticeGiven' | 'ended';
export const CONTRACT_STATES: ContractState[] = ['draft', 'negotiating', 'active', 'noticeGiven', 'ended'];

export type Confidentiality = 'internal' | 'confidential' | 'strictlyConfidential';
export type DeadlineKind = 'notice' | 'end' | 'rateFix';
export type NoticeAnchor = 'anytime' | 'monthEnd' | 'quarterEnd' | 'yearEnd' | 'contractEnd';

export interface ContractParty {
  role: 'internal' | 'counterparty' | 'guarantor';
  avatar: AvatarInfo;
}

export interface NoticePeriod {
  duration: number;
  unit: 'days' | 'weeks' | 'months';
}

export interface NoticeTerms {
  ours: NoticePeriod | undefined;   // drives the 'notice' reminder
  theirs: NoticePeriod | undefined; // display only
  to: NoticeAnchor;
}

export interface LoanTerms {
  direction: 'borrowed' | 'lent';
  principal: MoneyModel;
  interestRate: number;             // % p.a., 0 = zinslos
  rateFixedUntil: string;
  repayment: 'bullet' | 'linear' | 'annuity' | 'onDemand';
  repaymentAmount: MoneyModel | undefined;
  repaymentIntervalMonths: number;
  maturityDate: string;
  accountNo: string;
  collateral: string;
  outstanding: MoneyModel | undefined; // hand-maintained until 2.12
  outstandingAsOf: string;
}

export type CostSegment = 'operational' | 'development' | 'membership' | 'marketing';
export const COST_SEGMENTS: CostSegment[] = ['operational', 'development', 'membership', 'marketing'];
export type CostSource = 'api' | 'csv' | 'pdf' | 'manual';
export const COST_SOURCES: CostSource[] = ['api', 'csv', 'pdf', 'manual'];
export type BillingCycle = 'monthly' | 'quarterly' | 'yearly' | 'once';
export const BILLING_CYCLES: BillingCycle[] = ['monthly', 'quarterly', 'yearly', 'once'];

/** Platform cost dashboard (spec 1.198 §5.1). Legacy contracts lack the cost fields: coalesce on read. */
export interface SubscriptionTerms {
  vendor: AvatarInfo | undefined;   // who makes the product (often = the counterparty)
  plan: string;                     // «Blaze», «Max 20×», «Team, 1 seat»
  segment: CostSegment;             // default 'operational'
  costSource: CostSource;           // how cost entries arrive; default 'manual'
  sourceAccountId: string;          // billing account / org id at the provider; '' = none
  billingUrl: string;               // link to the provider's billing console
  processorKey: string;             // key in PROCESSOR_CATALOGUE; '' = not a processor of personal data
  dpaUrl: string;                   // only when processorKey is ''
  paymentAccountKey: string;        // account of the books that pays the bills (§6.5); '' = ask on import
}

export type ContractDocumentRole = 'contract' | 'annex' | 'amendment' | 'correspondence' | 'other';
export type ContractDocState = 'draft' | 'redline' | 'final' | 'signed';

export interface ContractDocumentRef {
  docKey: string;
  role: ContractDocumentRole;
  title: string;
  docState: ContractDocState;
  /** Every member of the contract's tenant may open this file (spec 1.97); carried to the next version. Legacy refs: undefined = false. */
  sharedWithMembers?: boolean;
}

/** What a generated contract file was built from (spec 1.246); makes «Neue Version erstellen» possible. */
export interface GeneratedInfo {
  templateKey: string;
  templateVersion: number;
  answers: Record<string, unknown>;   // as entered, by field key; pickers also `<key>Key`
  recipient: AvatarInfo;
  contact?: AvatarInfo;
  sender: AvatarInfo;
  signers: { side: 'ours' | 'theirs'; person: AvatarInfo }[];
}

/** State of the DeepSign run of a contract file (spec 1.246); written by the server only. */
export interface SigningInfo {
  esignId: string;
  state: 'running' | 'signed' | 'filed' | 'rejected' | 'withdrawn' | 'failed';
  startedAt: string;                  // StoreDateTime
  startedBy: string;                  // user key
}

export type SigningState = SigningInfo['state'];

/** A document of the collection `contract-documents`. */
export interface ContractDocumentModel extends DocumentModel {
  contractKey: string;
  generated?: GeneratedInfo;
  signing?: SigningInfo;
}

export class ContractModel implements OkrModel, NamedModel, SearchableModel, TaggedModel {
  public okey = DEFAULT_KEY;
  public tenants = DEFAULT_TENANTS;
  public isArchived = false;
  public index = DEFAULT_INDEX;
  public tags = DEFAULT_TAGS;
  public name = DEFAULT_NAME;
  public notes = DEFAULT_NOTES;

  public contractType: ContractType = 'other';
  public contractNumber = '';
  public state: ContractState = 'draft';

  public parties: ContractParty[] = [];
  public partyPersonKeys: string[] = [];        // derived on save
  public responsible: AvatarInfo | undefined;

  public signingDate = '';
  public startDate = '';
  public endDate = '';                          // '' = open-ended
  public notice: NoticeTerms | undefined;
  public autoRenewMonths = 0;
  public noticeGivenDate = '';
  public noticeGivenBy: 'us' | 'them' | '' = '';
  public effectiveEndDate = '';

  public nextDeadline = '';                     // derived
  public nextDeadlineKind: DeadlineKind | '' = '';
  public reminderLeadDays: number[] = [];       // [] = default [90, 30, 7]
  public remindersSent: string[] = [];          // scanner only

  public value: MoneyModel | undefined;
  public billingCycle = '';                     // legacy free text; subscriptions write a BillingCycle

  public confidentiality: Confidentiality = 'internal';
  public isStrictlyConfidential = false;        // derived
  public documents: ContractDocumentRef[] = [];
  public abstract = '';
  public abstractSource: 'ai' | 'manual' | '' = '';

  public loan: LoanTerms | undefined;
  public subscription: SubscriptionTerms | undefined = undefined;
  /** The bills (Kreditoren) of this contract; the link lives here, BillModel stays unchanged (spec 1.198 §5.1). */
  public billKeys: string[] = [];

  /** '<modelType>.<okey>' of what produced the contract, e.g. 'approval.<okey>' (spec 1.87 §4.3); '' = manual */
  public sourceRef = '';

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const ContractCollection = 'contracts';
export const ContractModelName = 'contract';
/** Dossier files — DocumentModel shape + contractKey/partyPersonKeys/confidentiality/isStrictlyConfidential; CF-write-only. */
export const ContractDocumentCollection = 'contract-documents';
