import { describe, expect, it } from 'vitest';
import { DomainValidationError } from '../errors.js';
import { PaymentHandle } from './PaymentHandle.js';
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

describe('PaymentMethods.isCurrent', () => {
  const list = PaymentMethods.reconstitute({ venmo: { id: '66666666-6666-7666-8666-666666666666', handle: 'my-venmo' }, zelle: null });

  it('counts a Venmo handle as current whatever its capitals', () => {
    expect(list.isCurrent(PaymentHandle.from('venmo', 'My-Venmo'))).toBe(true);
  });
  it("counts a Venmo handle other than the list's as not current", () => {
    expect(list.isCurrent(PaymentHandle.from('venmo', 'old-venmo'))).toBe(false);
  });
  it('counts a handle as not current when the list has none for its method', () => {
    expect(list.isCurrent(PaymentHandle.from('zelle', 'me@example.com'))).toBe(false);
  });
});