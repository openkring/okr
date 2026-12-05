import { escapeHtml } from './mention.util';

/**
 * Content field that marks an `m.room.message` as an emergency alarm (the SOS button).
 * Our renderer shows the caller's pill as a full-name chip when it is set; a forged field
 * changes nothing but the pill's shape, so it is not checked against the sender.
 */
export const EMERGENCY_FIELD = 'org.okr.emergency';

/** The parts an emergency alarm is assembled from (all texts already translated). */
export interface EmergencyAlarmParts {
  /** full Matrix user id of the caller, e.g. '@p1:example.org' — the caller IS the sender */
  userId: string;
  /** 'First Last' of the caller */
  name: string;
  /** e.g. 'braucht Hilfe an diesem Ort: ' */
  text: string;
  /** the caller's phone number as stored, '' when there is none */
  phone: string;
  /** label template with a `{phone}` placeholder, e.g. 'Telefon: {phone}' */
  phoneLabel: string;
}

/**
 * The `tel:` href for a stored phone number: only digits and one leading `+` survive, so
 * '079 123 45 67' becomes 'tel:0791234567'. Returns undefined when no digit is left.
 */
export function telHref(phone: string): string | undefined {
  const trimmed = (phone ?? '').trim();
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return undefined;
  return 'tel:' + (trimmed.startsWith('+') ? '+' : '') + digits;
}

/**
 * The Matrix content of an emergency alarm (without `msgtype` and location fields).
 *
 * `body` is the plain text other clients and push notifications show — unchanged from before:
 * 'First Last text' plus a phone line. `formatted_body` carries the caller as a `matrix.to`
 * person anchor (rendered by `decorateMentionPills` as a chip that opens the person) and the
 * number as a `tel:` anchor, so a responder calls back with one tap.
 */
export function buildEmergencyContent(parts: EmergencyAlarmParts): Record<string, unknown> {
  const phone = (parts.phone ?? '').trim();
  const phoneLine = phone ? '\n' + parts.phoneLabel.replace('{phone}', phone) : '';
  const body = parts.name + ' ' + parts.text + phoneLine;

  const tel = phone ? telHref(phone) : undefined;
  const phoneHtml = tel ? `<a href="${escapeHtml(tel)}">${escapeHtml(phone)}</a>` : escapeHtml(phone);
  const [before, after = ''] = parts.phoneLabel.split('{phone}');
  const phoneLineHtml = phone ? '<br>' + escapeHtml(before) + phoneHtml + escapeHtml(after) : '';
  const formatted_body =
    `<a href="https://matrix.to/#/${escapeHtml(parts.userId)}">${escapeHtml(parts.name)}</a> ` +
    escapeHtml(parts.text) + phoneLineHtml;

  return { body, format: 'org.matrix.custom.html', formatted_body, [EMERGENCY_FIELD]: true };
}

/** Is this message content an emergency alarm? */
export function isEmergencyContent(content: Record<string, unknown> | undefined): boolean {
  return content?.[EMERGENCY_FIELD] === true;
}
