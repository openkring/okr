import { enforce, omitWhen, staticSuite, test } from 'vest';

import { EMAIL_LENGTH } from '@okr/shared-constants';

import { ResponsibilityModel } from '@okr/shared-models';
import { avatarValidations, baseValidations, dateValidations, isReservedLocalPart, isValidLocalPart, splitAddress, stringValidations } from '@okr/shared-util-core';

const ALIAS_PFX = '@relationship/responsibility/feature.';

export const responsibilityValidations = staticSuite((model: ResponsibilityModel, tenants: string, emailDomain = '', takenAddresses: string[] = []) => {
  baseValidations(model, tenants, '');

  avatarValidations('responsibleAvatar', model.responsibleAvatar);
  dateValidations('validFrom', model.validFrom);
  dateValidations('validTo', model.validTo);

  // public role address (club alias); optional, missing on responsibilities saved before 2026-11-10
  omitWhen(model.email === undefined, () => {
    stringValidations('email', model.email, EMAIL_LENGTH);
  });
  // managed forwarding (spec 1.186): the address must be a usable one on the club domain.
  // Vest keeps only the first failing test per field, so these sit before the generic format check
  // and the most specific message wins.
  omitWhen(!model.hasManagedAlias || !emailDomain, () => {
    const { localPart, domain } = splitAddress((model.email ?? '').trim());
    test('email', ALIAS_PFX + 'alias.error.domain', () => {
      enforce(domain.toLowerCase()).equals(emailDomain.toLowerCase());
    });
    test('email', ALIAS_PFX + 'alias.error.localPart', () => {
      enforce(isValidLocalPart(localPart)).isTruthy();
    });
    omitWhen(!isValidLocalPart(localPart), () => {
      test('email', ALIAS_PFX + 'alias.error.reserved', () => {
        enforce(isReservedLocalPart(localPart)).isFalsy();
      });
    });
    test('email', ALIAS_PFX + 'alias.error.taken', () => {
      enforce(takenAddresses.some(a => a.trim().toLowerCase() === (model.email ?? '').trim().toLowerCase())).isFalsy();
    });
  });

  omitWhen(!model.email, () => {
    test('email', 'invalidValue', () => {
      enforce(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(model.email ?? '')).isTruthy();
    });
  });

  if (model.delegateAvatar) {
    avatarValidations('delegateAvatar', model.delegateAvatar);
    dateValidations('delegateValidFrom', model.delegateValidFrom);
    dateValidations('delegateValidTo', model.delegateValidTo);
  }
});
