import { PaymentHandle, type PaymentMethod } from './PaymentHandle.js';
import { UuidId } from './UuidId.js';

/** One of the list's handles, with the id of the owner_pii row that stores it (ADR-0090). */
export type ListHandle = { readonly id: UuidId; readonly payment: PaymentHandle };

/** How guests can pay for a group gift: the list's current Venmo and Zelle handles. */
export class PaymentMethods {
  static readonly none = new PaymentMethods(null, null);

  /** Null means none for that method. */
  private constructor(
    readonly venmo: ListHandle | null,
    readonly zelle: ListHandle | null,
  ) {}

  /** The list's handles, new or stored, each with its row's id; a blank or badly formed one is refused. */
  static from(props: Record<PaymentMethod, { id: string; handle: string } | null>): PaymentMethods {
    const handleOf = (method: PaymentMethod) => {
      const given = props[method];
      return given && { id: UuidId.from(given.id), payment: PaymentHandle.from(method, given.handle) };
    };
    return new PaymentMethods(handleOf('venmo'), handleOf('zelle'));
  }

  /**
   * These handles changed to the owner's new text; both are required, so a forgotten one can't clear a handle.
   * A blank one is dropped, a method the list already had keeps its row id, and a new one gets a fresh id.
   */
  change(raw: { venmoHandle: string | null; zelleHandle: string | null }, ids: { generateEntityId(): string }): PaymentMethods {
    const changed = (method: PaymentMethod, handle: string | null) => {
      if (handle === null || handle.trim() === '') return null;
      return { id: this[method]?.id ?? UuidId.from(ids.generateEntityId()), payment: PaymentHandle.from(method, handle) };
    };
    return new PaymentMethods(changed('venmo', raw.venmoHandle), changed('zelle', raw.zelleHandle));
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
