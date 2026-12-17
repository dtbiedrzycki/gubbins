import type { PaymentMethods } from '../../domain/value-objects/PaymentMethods.js';

/** The list's current handles, as both the guest and the owner view show them. Mirrors `paymentHandlesSchema` in @gubbins/shared-types. */
export interface PaymentHandlesView {
  venmoHandle: string | null;
  zelleHandle: string | null;
}

export function toPaymentHandlesView(paymentMethods: PaymentMethods): PaymentHandlesView {
  return { venmoHandle: paymentMethods.venmoHandle, zelleHandle: paymentMethods.zelleHandle };
}
