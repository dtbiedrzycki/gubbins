import { describe, expect, it } from 'vitest';
import { DomainValidationError } from '../errors.js';
import { PaymentMethods } from './PaymentMethods.js';

const VENMO_ROW = '66666666-6666-7666-8666-666666666666';

describe('PaymentMethods.from', () => {
  it('gives a list no handle for a method passed null', () => {
    expect(PaymentMethods.from({ venmo: null, zelle: null }).isEmpty()).toBe(true);
  });
  it('refuses a blank Venmo handle instead of reading it as none', () => {
    expect(() => PaymentMethods.from({ venmo: { id: VENMO_ROW, handle: '  ' }, zelle: null })).toThrow(DomainValidationError);
  });
  it('keeps the id given with a handle', () => {
    expect(PaymentMethods.from({ venmo: { id: VENMO_ROW, handle: 'my-venmo' }, zelle: null }).venmo?.id.value).toBe(VENMO_ROW);
  });
});
