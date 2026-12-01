import { describe, expect, it } from 'vitest';
import { PaymentHandle } from './PaymentHandle.js';
import { PaymentMethods } from './PaymentMethods.js';

const VENMO_ROW = '66666666-6666-7666-8666-666666666666';
const NEW_ROW = '77777777-7777-7777-8777-777777777777';
const ids = { generateEntityId: () => NEW_ROW };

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

describe('PaymentMethods.change', () => {
  const list = PaymentMethods.from({ venmo: { id: VENMO_ROW, handle: 'my-venmo' }, zelle: null });

  it('gives a changed handle its old row id', () => {
    const changed = list.change({ venmoHandle: 'new-venmo', zelleHandle: null }, ids);
    expect([changed.venmo?.id.value, changed.venmoHandle]).toEqual([VENMO_ROW, 'new-venmo']);
  });
  it('mints a row id for a handle the list did not have', () => {
    const changed = list.change({ venmoHandle: 'my-venmo', zelleHandle: 'me@example.com' }, ids);
    expect([changed.zelle?.id.value, changed.zelleHandle]).toEqual([NEW_ROW, 'me@example.com']);
  });
  it('drops a handle cleared to blank', () => {
    expect(list.change({ venmoHandle: '  ', zelleHandle: null }, ids).isEmpty()).toBe(true);
  });
});
