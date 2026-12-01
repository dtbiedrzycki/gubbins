import { describe, expect, it } from 'vitest';
import { PaymentHandle } from './PaymentHandle.js';
import { PaymentMethods } from './PaymentMethods.js';

const VENMO_ROW = '66666666-6666-7666-8666-666666666666';

describe('PaymentMethods.from', () => {
  it('gives a list no handle for a method passed null', () => {
    expect(PaymentMethods.from({ venmo: null, zelle: null }).isEmpty()).toBe(true);
  });
  it('gives a handle the row id passed with it', () => {
    expect(PaymentMethods.from({ venmo: { id: VENMO_ROW, handle: 'my-venmo' }, zelle: null }).venmo?.id.value).toBe(VENMO_ROW);
  });
});

describe('PaymentMethods.isCurrent', () => {
  const list = PaymentMethods.from({ venmo: { id: VENMO_ROW, handle: 'my-venmo' }, zelle: null });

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