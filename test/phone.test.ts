import { describe, expect, it } from 'vitest';

import {
  assertValidExtension,
  InvalidPhoneNumberError,
  maskNumber,
  normalizeE164,
} from '../src/relay/phone';

describe('normalizeE164', () => {
  it('keeps a well-formed E.164 number', () => {
    expect(normalizeE164('+919876543210')).toBe('+919876543210');
  });

  it('strips spaces, dashes and parentheses', () => {
    expect(normalizeE164('+91 98765-43210')).toBe('+919876543210');
    expect(normalizeE164('(011) 4000 0000', '+91')).toBe('+911140000000');
  });

  it('prepends the default country code to a bare national number', () => {
    expect(normalizeE164('9876543210', '+91')).toBe('+919876543210');
  });

  it('drops a leading trunk zero before applying the country code', () => {
    expect(normalizeE164('09876543210', '+91')).toBe('+919876543210');
  });

  it('converts a 00 international prefix to +', () => {
    expect(normalizeE164('00919876543210')).toBe('+919876543210');
  });

  it('rejects empty input', () => {
    expect(() => normalizeE164('')).toThrow(InvalidPhoneNumberError);
  });

  it('rejects letters', () => {
    expect(() => normalizeE164('+91-CALL-ME')).toThrow(InvalidPhoneNumberError);
  });

  it('rejects numbers that are too short', () => {
    expect(() => normalizeE164('+12345')).toThrow(InvalidPhoneNumberError);
  });
});

describe('maskNumber', () => {
  it('keeps prefix and last four digits', () => {
    expect(maskNumber('+919876543210')).toBe('+9198****3210');
  });

  it('never reveals the full number for short inputs', () => {
    expect(maskNumber('1001')).toBe('****');
  });

  it('handles numbers without a plus', () => {
    expect(maskNumber('919876543210')).toBe('9198****3210');
  });
});

describe('assertValidExtension', () => {
  it('accepts a normal extension', () => {
    expect(assertValidExtension('1001')).toBe('1001');
  });

  it('rejects an extension with spaces', () => {
    expect(() => assertValidExtension('10 01')).toThrow(InvalidPhoneNumberError);
  });
});
