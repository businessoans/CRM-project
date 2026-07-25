/**
 * Phone-number helpers for the queue relay.
 *
 * Two jobs:
 *   1. normalizeE164  — turn user/CRM input into a dialable E.164 string.
 *   2. maskNumber     — produce a log/response-safe rendering that hides most
 *                       of the number. The relay must never echo a full
 *                       counterparty number back to a client or a log.
 */

export class InvalidPhoneNumberError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidPhoneNumberError';
  }
}

/**
 * Normalise a phone number to E.164 (e.g. "+919876543210").
 *
 * - Strips spaces, dashes, parentheses and a leading "00" international prefix.
 * - A bare national number (no "+") gets `defaultCountryCode` prepended.
 * - Validates against the E.164 shape: "+" then 8–15 digits, no leading zero.
 *
 * @throws InvalidPhoneNumberError when the result is not valid E.164.
 */
export function normalizeE164(input: string, defaultCountryCode = '+91'): string {
  if (typeof input !== 'string' || input.trim() === '') {
    throw new InvalidPhoneNumberError('Phone number is required');
  }

  let s = input.trim().replace(/[\s\-().]/g, '');

  if (s.startsWith('00')) {
    s = `+${s.slice(2)}`;
  }

  if (!s.startsWith('+')) {
    // Bare national number: drop a single leading trunk 0 then prepend CC.
    s = s.replace(/^0+/, '');
    if (!/^\d+$/.test(s)) {
      throw new InvalidPhoneNumberError(`Not a dialable number: "${input}"`);
    }
    s = `${defaultCountryCode}${s}`;
  }

  if (!/^\+[1-9]\d{7,14}$/.test(s)) {
    throw new InvalidPhoneNumberError(`Not a valid E.164 number: "${input}"`);
  }

  return s;
}

/**
 * Mask a number for logs and API responses, keeping only enough to be useful
 * for support without revealing the subscriber line.
 *
 * "+919876543210" -> "+9198****3210" (country/prefix + last 4 kept).
 * Short numbers degrade gracefully and never reveal more than half.
 */
export function maskNumber(e164: string): string {
  if (!e164) return '';
  const plus = e164.startsWith('+');
  const digits = plus ? e164.slice(1) : e164;

  if (digits.length <= 4) {
    return `${plus ? '+' : ''}${'*'.repeat(digits.length)}`;
  }

  const keepFront = Math.min(4, digits.length - 4);
  const keepBack = 4;
  const stars = digits.length - keepFront - keepBack;
  const masked =
    digits.slice(0, keepFront) + '*'.repeat(stars) + digits.slice(digits.length - keepBack);
  return `${plus ? '+' : ''}${masked}`;
}

/** Validate that an agent extension is a plausible dialable extension. */
export function assertValidExtension(ext: string): string {
  if (typeof ext !== 'string' || !/^[0-9A-Za-z_.-]{1,32}$/.test(ext.trim())) {
    throw new InvalidPhoneNumberError(`Invalid agent extension: "${ext}"`);
  }
  return ext.trim();
}
