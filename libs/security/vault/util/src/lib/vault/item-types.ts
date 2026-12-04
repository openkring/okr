export type VaultItemType = 'login' | 'note' | 'creditCard' | 'identity' | 'apiCredentials' | 'document';

export interface CustomField {
  label: string;
  value: string;
  concealed: boolean;
}

export interface VaultFileRef {
  fileId: string;
  name: string;
  mimeType: string;
  size: number;
  /** base64url file data key (DEK) */
  dek: string;
}

export interface VaultItemPayload {
  title: string;
  type: VaultItemType;
  favorite: boolean;
  tags: string[];
  notes: string;
  fields: Record<string, string>;
  custom: CustomField[];
  file?: VaultFileRef;
}

const f = (key: string, concealed = false) => ({ key, concealed });

export const ITEM_FIELDS: Record<VaultItemType, { key: string; concealed: boolean }[]> = {
  login: [f('username'), f('password', true), f('urls'), f('totp', true)],
  creditCard: [f('cardholder'), f('number', true), f('expiry'), f('cvc', true), f('pin', true), f('brand')],
  identity: [f('name'), f('dob'), f('address'), f('phone'), f('email'), f('ahv', true), f('passportNo', true), f('passportExpiry')],
  apiCredentials: [f('service'), f('baseUrl'), f('keyId'), f('secret', true), f('scheme'), f('expiry')],
  note: [f('text')],
  document: [f('description')],
};
