import { describe, expect, it } from 'vitest';
import { DomainValidationError } from '../errors.js';
import { PaymentMethods } from './PaymentMethods.js';

describe('PaymentMethods.from', () => {
  it('gives a list no handle for a method passed null', () => {
    expect(PaymentMethods.from({ venmoHandle: null, zelleHandle: null }).isEmpty()).toBe(true);
  });
  it('refuses a blank Venmo handle instead of reading it as none', () => {
    expect(() => PaymentMethods.from({ venmoHandle: '  ' })).toThrow(DomainValidationError);
  });
});
