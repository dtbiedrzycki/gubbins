import { PaymentHandle, type PaymentMethod } from './PaymentHandle.js';
import { UuidId } from './UuidId.js';

/** One of the list's handles, with the id of the owner_pii row that stores it (ADR-0090). */
export interface ListHandle {
  readonly id: UuidId;
  readonly payment: PaymentHandle;
}

/** A handle with the id of the row that stores it; null means none for that method. */
export type HandleProps = { id: string; handle: string } | null;

/** How guests can pay for a group gift: the list's current Venmo and Zelle handles. */
export class PaymentMethods {
  static readonly none = new PaymentMethods(null, null);

  private constructor(readonly venmo: ListHandle | null, readonly zelle: ListHandle | null) {}

  /** The list's handles, new or stored; a blank or badly formed one is refused. */
  static from(props: { venmo: HandleProps; zelle: HandleProps }): PaymentMethods {
    const handleOf = (method: PaymentMethod, given: HandleProps): ListHandle | null =>
      given && { id: UuidId.from(given.id), payment: PaymentHandle.from(method, given.handle) };
    return new PaymentMethods(handleOf('venmo', props.venmo), handleOf('zelle', props.zelle));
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
