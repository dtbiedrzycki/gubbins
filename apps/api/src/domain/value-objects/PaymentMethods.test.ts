import { describe, expect, it } from 'vitest';
import { DomainValidationError } from '../errors.js';
import { PaymentMethods } from './PaymentMethods.js';

const VENMO_ROW = '66666666-6666-7666-8666-666666666666';
const ids = { generateEntityId: () => VENMO_ROW };

describe('PaymentMethods.mint', () => {
  it('gives a list no handle for a method passed null', () => {
    expect(PaymentMethods.mint({ venmoHandle: null, zelleHandle: null }, ids).isEmpty()).toBe(true);
  });
  it('refuses a blank Venmo handle instead of reading it as none', () => {
    expect(() => PaymentMethods.mint({ venmoHandle: '  ' }, ids)).toThrow(DomainValidationError);
  });
  it('mints a row id for the Venmo handle a new list starts with', () => {
    expect(PaymentMethods.mint({ venmoHandle: 'my-venmo' }, ids).venmo?.id.value).toBe(VENMO_ROW);
  });
});
