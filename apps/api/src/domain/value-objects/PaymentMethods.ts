import { PaymentHandle, type PaymentMethod } from './PaymentHandle.js';
import { UuidId } from './UuidId.js';

/** How guests can pay for a group gift: the list's current Venmo and Zelle handles. */
export class PaymentMethods {
  static readonly none = new PaymentMethods(null, null);

  /** Each handle carries the id of the owner_pii row that stores it (ADR-0090); null means none for that method. */
  private constructor(
    readonly venmo: { readonly id: UuidId; readonly payment: PaymentHandle } | null,
    readonly zelle: { readonly id: UuidId; readonly payment: PaymentHandle } | null,
  ) {}

  /** The list's handles, new or stored, each with its row's id; a blank or badly formed one is refused. */
  static from(props: Record<PaymentMethod, { id: string; handle: string } | null>): PaymentMethods {
    const handleOf = (method: PaymentMethod) => {
      const given = props[method];
      return given && { id: UuidId.from(given.id), payment: PaymentHandle.from(method, given.handle) };
    };
    return new PaymentMethods(handleOf('venmo'), handleOf('zelle'));
  }

  get venmoHandle(): string | null {
    return this.venmo?.payment.handle ?? null;
  }

  get zelleHandle(): string | null {
    return this.zelle?.payment.handle ?? null;
  }

  /** Whether `reported` is the list's handle for its method today; Venmo usernames ignore case, and Zelle handles are already normalized. */
  isCurrent(reported: PaymentHandle): boolean {
    const currentHandle = this[reported.method]?.payment.handle;
    if (currentHandle === undefined) return false;
    return reported.method === 'venmo' ? currentHandle.toLowerCase() === reported.handle.toLowerCase() : currentHandle === reported.handle;
  }

  isEmpty(): boolean {
    return this.venmo === null && this.zelle === null;
  }
}
