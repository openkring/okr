import { describe, expect, it } from 'vitest';
import { buildEmergencyContent, EMERGENCY_FIELD, isEmergencyContent, telHref } from './emergency.util';
import { decorateMentionPills } from './mention-link.util';

const parts = {
  userId: '@p1:example.org',
  name: 'Anna Meier',
  text: 'braucht Hilfe an diesem Ort: ',
  phone: '+41 79 123 45 67',
  phoneLabel: 'Telefon: {phone}',
};

describe('telHref', () => {
  it('keeps a leading + and the digits only', () => {
    expect(telHref('+41 79 123 45 67')).toBe('tel:+41791234567');
  });

  it('strips separators from a local number', () => {
    expect(telHref('079/123-45 67')).toBe('tel:0791234567');
  });

  it('returns undefined when no digit is left', () => {
    expect(telHref(' - ')).toBeUndefined();
    expect(telHref('')).toBeUndefined();
  });
});

describe('buildEmergencyContent', () => {
  it('keeps the plain body unchanged: name, text and a phone line', () => {
    const c = buildEmergencyContent(parts);
    expect(c['body']).toBe('Anna Meier braucht Hilfe an diesem Ort: \nTelefon: +41 79 123 45 67');
  });

  it('links the caller as a matrix.to person anchor and the number as a tel: link', () => {
    const c = buildEmergencyContent(parts);
    expect(c['format']).toBe('org.matrix.custom.html');
    expect(c['formatted_body']).toBe(
      '<a href="https://matrix.to/#/@p1:example.org">Anna Meier</a> braucht Hilfe an diesem Ort: ' +
        '<br>Telefon: <a href="tel:+41791234567">+41 79 123 45 67</a>',
    );
    expect(c[EMERGENCY_FIELD]).toBe(true);
  });

  it('leaves the phone line out when there is no number', () => {
    const c = buildEmergencyContent({ ...parts, phone: '', text: 'braucht Hilfe (Ort unbekannt)' });
    expect(c['body']).toBe('Anna Meier braucht Hilfe (Ort unbekannt)');
    expect(c['formatted_body']).toBe('<a href="https://matrix.to/#/@p1:example.org">Anna Meier</a> braucht Hilfe (Ort unbekannt)');
  });

  it('escapes html in name and texts', () => {
    const c = buildEmergencyContent({ ...parts, name: 'A <b>B</b>', phone: '' });
    expect(c['formatted_body']).toContain('>A &lt;b&gt;B&lt;/b&gt;</a>');
  });

  it('is recognised by isEmergencyContent', () => {
    expect(isEmergencyContent(buildEmergencyContent(parts))).toBe(true);
    expect(isEmergencyContent({ body: 'x' })).toBe(false);
    expect(isEmergencyContent(undefined)).toBe(false);
  });

  it('renders as a full-name chip and keeps the tel link', () => {
    const html = decorateMentionPills(buildEmergencyContent(parts)['formatted_body'] as string, () => 'https://img/a.jpg', { fullName: true });
    expect(html).toContain('<a href="https://matrix.to/#/@p1:example.org" class="okr-mention-pill okr-person-chip"><img class="okr-mention-avatar" src="https://img/a.jpg" alt="" />Anna Meier</a>');
    expect(html).toContain('<a href="tel:+41791234567">+41 79 123 45 67</a>');
  });
});
