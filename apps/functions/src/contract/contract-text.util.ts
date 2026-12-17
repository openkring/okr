import { ContractModel, ContractParty, ContractType, CurrencyDefinitions, MoneyModel, NoticeAnchor, NoticePeriod } from '@okr/shared-models';
import { DateFormat, convertDateFormatToString } from '@okr/shared-util-core';

/** Wording of the contract lib's de.json `type`, except `other`, which reads «Vertrag» inside a sentence. */
const TYPE_NAMES: Record<ContractType, string> = {
  loan: 'Darlehen',
  mortgage: 'Hypothek',
  partnerContract: 'Partnervertrag',
  mandate: 'Auftrag',
  workContract: 'Werkvertrag',
  lease: 'Mietvertrag',
  employment: 'Arbeitsvertrag',
  purchase: 'Kaufvertrag',
  nda: 'Geheimhaltungsvereinbarung',
  license: 'Lizenzvertrag',
  serviceAgreement: 'Dienstleistungsvertrag',
  insurance: 'Versicherung',
  subscription: 'Abo',
  other: 'Vertrag',
};

const ANCHORS: Record<NoticeAnchor, string> = {
  anytime: 'auf jeden beliebigen Tag',
  monthEnd: 'auf Ende Monat',
  quarterEnd: 'auf Ende Quartal',
  yearEnd: 'auf Ende Jahr',
  contractEnd: 'auf das Vertragsende',
};

const UNITS: Record<NoticePeriod['unit'], [string, string]> = {
  days: ['Tag', 'Tage'],
  weeks: ['Woche', 'Wochen'],
  months: ['Monat', 'Monate'],
};

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function viewDate(value: unknown): string {
  const stored = text(value);
  if (!stored) return '';
  try {
    return convertDateFormatToString(stored, DateFormat.StoreDate, DateFormat.ViewDate, false);
  } catch {
    return '';
  }
}

function count(amount: number, unit: [string, string]): string {
  return `${amount} ${amount === 1 ? unit[0] : unit[1]}`;
}

function partyNames(parties: ContractParty[], role: ContractParty['role']): string {
  return parties
    .filter((p) => p?.role === role)
    .map((p) => [text(p.avatar?.name1), text(p.avatar?.name2)].filter(Boolean).join(' '))
    .filter(Boolean)
    .join(', ');
}

function intro(contract: Partial<ContractModel>): string {
  const type = TYPE_NAMES[contract.contractType as ContractType] ?? TYPE_NAMES.other;
  const parties = Array.isArray(contract.parties) ? contract.parties : [];
  const internal = partyNames(parties, 'internal');
  const counterparty = partyNames(parties, 'counterparty');
  if (internal && counterparty) return `${type} zwischen ${internal} und ${counterparty}.`;
  if (counterparty) return `${type} mit ${counterparty}.`;
  return `${type}.`;
}

function dates(contract: Partial<ContractModel>): string {
  const start = viewDate(contract.startDate);
  const end = viewDate(contract.endDate);
  if (start && end) return `Beginn ${start}, Ende ${end}.`;
  if (start) return `Beginn ${start}, unbefristet.`;
  if (end) return `Ende ${end}.`;
  return '';
}

function notice(contract: Partial<ContractModel>): string {
  const ours = contract.notice?.ours;
  const duration = Number(ours?.duration);
  const unit = ours ? UNITS[ours.unit] : undefined;
  if (!unit || !Number.isFinite(duration) || duration <= 0) return '';
  const anchor = ANCHORS[contract.notice?.to as NoticeAnchor];
  return `Kündigungsfrist ${count(duration, unit)}${anchor ? ` ${anchor}` : ''}.`;
}

function renewal(contract: Partial<ContractModel>): string {
  const months = Number(contract.autoRenewMonths);
  if (!Number.isFinite(months) || months <= 0) return '';
  return `Verlängert sich jeweils um ${count(months, UNITS.months)}.`;
}

function money(value: Partial<MoneyModel> | undefined): string {
  const amount = Number(value?.amount);
  if (!value || !Number.isFinite(amount) || amount === 0) return '';
  const currency = text(value.currency);
  const precision = CurrencyDefinitions[currency]?.precision ?? 2;
  const shown = (amount / 10 ** precision).toFixed(precision);
  return currency ? `${currency} ${shown}` : shown;
}

function amount(contract: Partial<ContractModel>): string {
  const shown = money(contract.value) || money(contract.loan?.principal);
  return shown ? `Betrag ${shown}.` : '';
}

/**
 * The contract summary written from its own fields, for when Gemini is blocked. Old contracts can lack any
 * field: what is unknown is left out, nothing throws.
 */
export function contractTextFromFields(contract: Partial<ContractModel>): string {
  return [intro(contract), dates(contract), notice(contract), renewal(contract), amount(contract)].filter(Boolean).join(' ');
}
