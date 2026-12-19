import { RuleResult, severityOf } from './security-rules';

/** Spec 1.228 §5, rules F1-F3, M1-M2, X1, I1-I3, V1, O1. Pure; the functions turn counters and lookups into signals. */

export type TriggerRuleId =
  | 'ibanThenPayment' | 'paymentNewHolder' | 'accountingBackend' | 'mailAfterSuspicious' | 'firstMassMailing'
  | 'massDelete' | 'credentialMinted' | 'matrixNewNet' | 'vaultProbe' | 'operatorAccountOff';

export const TRIGGER_RULE_IDS: readonly TriggerRuleId[] = [
  'ibanThenPayment', 'paymentNewHolder', 'accountingBackend', 'mailAfterSuspicious', 'firstMassMailing',
  'massDelete', 'credentialMinted', 'matrixNewNet', 'vaultProbe', 'operatorAccountOff',
];

export const TRIGGER_RULE_SCORES: Readonly<Record<TriggerRuleId, number>> = {
  ibanThenPayment: 80, paymentNewHolder: 40, accountingBackend: 60, mailAfterSuspicious: 80, firstMassMailing: 20,
  massDelete: 60, credentialMinted: 40, matrixNewNet: 30, vaultProbe: 60,
  operatorAccountOff: 90, // O1: an operator's login is disabled or deleted; without it nobody lifts a lock in the app
};

export const MASS_MAILING_MIN = 50;
export const MASS_DELETE_MIN = 20;
export const VAULT_FAIL_MIN = 3;
/** A payment within this window after an IBAN change counts as F1. */
export const IBAN_PAYMENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function result<R extends TriggerRuleId>(order: readonly R[], fired: ReadonlySet<R>): RuleResult<R> {
  const rules = order.filter((id) => fired.has(id));
  const score = rules.reduce((acc, id) => acc + TRIGGER_RULE_SCORES[id], 0);
  return { rules, score, severity: severityOf(score) };
}

const PAYMENT_ORDER: readonly TriggerRuleId[] = ['ibanThenPayment', 'paymentNewHolder'];
const MAILING_ORDER: readonly TriggerRuleId[] = ['mailAfterSuspicious', 'firstMassMailing'];
const DELETE_ORDER: readonly TriggerRuleId[] = ['massDelete'];
const VAULT_ORDER: readonly TriggerRuleId[] = ['vaultProbe'];
const PERSISTENCE_ORDER: readonly TriggerRuleId[] = ['credentialMinted', 'matrixNewNet'];

export interface PaymentSignals {
  changedIbanPaid: boolean; // a payment to an IBAN changed within IBAN_PAYMENT_WINDOW_MS
  firstReleaseByHolder: boolean; // the releasing holder never released before
  booksHaveOtherHolder: boolean; // these books already had another holder
}

export function evaluatePaymentRules(s: PaymentSignals): RuleResult<TriggerRuleId> {
  const fired = new Set<TriggerRuleId>();
  if (s.changedIbanPaid) fired.add('ibanThenPayment');
  if (s.firstReleaseByHolder && s.booksHaveOtherHolder) fired.add('paymentNewHolder');
  return result(PAYMENT_ORDER, fired);
}

export interface MailingSignals {
  recipients: number;
  takeoverWithin24h: boolean;
  massMailingIn90d: boolean; // an earlier mass mailing within 90 days
}

export function evaluateMailingRules(s: MailingSignals): RuleResult<TriggerRuleId> {
  const fired = new Set<TriggerRuleId>();
  if (s.recipients >= MASS_MAILING_MIN) {
    if (s.takeoverWithin24h) fired.add('mailAfterSuspicious');
    if (!s.massMailingIn90d) fired.add('firstMassMailing');
  }
  return result(MAILING_ORDER, fired);
}

export function evaluateDeleteRules(s: { deletesLastHour: number }): RuleResult<TriggerRuleId> {
  const fired = new Set<TriggerRuleId>();
  if (s.deletesLastHour >= MASS_DELETE_MIN) fired.add('massDelete');
  return result(DELETE_ORDER, fired);
}

export function evaluateVaultRules(s: { failuresLast15Min: number }): RuleResult<TriggerRuleId> {
  const fired = new Set<TriggerRuleId>();
  if (s.failuresLast15Min >= VAULT_FAIL_MIN) fired.add('vaultProbe');
  return result(VAULT_ORDER, fired);
}

export function evaluatePersistenceRules(s: { kind: 'carddav' | 'calendarFeed' | 'matrix'; newNetwork: boolean }): RuleResult<TriggerRuleId> {
  const fired = new Set<TriggerRuleId>();
  if (s.kind === 'matrix') {
    if (s.newNetwork) fired.add('matrixNewNet');
  } else {
    fired.add('credentialMinted');
  }
  return result(PERSISTENCE_ORDER, fired);
}
