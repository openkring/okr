import { describe, expect, it } from 'vitest';

import { INQUIRY_MESSAGE_MAX, INQUIRY_MESSAGE_MIN, inquiryValidations } from './inquiry.validations';

describe('inquiryValidations', () => {
  it('rejects a message that is too short', () => {
    expect(inquiryValidations('x'.repeat(INQUIRY_MESSAGE_MIN - 1)).getErrors('message')).not.toEqual([]);
    expect(inquiryValidations('   short   ').isValid()).toBe(false);
  });
  it('accepts the boundaries', () => {
    expect(inquiryValidations('x'.repeat(INQUIRY_MESSAGE_MIN)).isValid()).toBe(true);
    expect(inquiryValidations('x'.repeat(INQUIRY_MESSAGE_MAX)).isValid()).toBe(true);
  });
  it('rejects a message that is too long', () => {
    expect(inquiryValidations('x'.repeat(INQUIRY_MESSAGE_MAX + 1)).getErrors('message')).not.toEqual([]);
  });
});
