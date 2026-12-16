import { ContributionAmountError, DomainValidationError, HoldLapsedError, HoldNotActiveError, HoldNotFoundError, ItemUnavailableError } from '../errors.js';
import type { ContributionPledgedEvent } from '../events/ContributionPledgedEvent.js';
import type { BuyUndoneEvent } from '../events/BuyUndoneEvent.js';
import type { HoldExtendedEvent } from '../events/HoldExtendedEvent.js';
import type { HoldReleasedEvent } from '../events/HoldReleasedEvent.js';
import type { ItemHeldEvent } from '../events/ItemHeldEvent.js';
import type { ItemPurchasedEvent } from '../events/ItemPurchasedEvent.js';
import { Contribution } from './Contribution.js';
import { Hold, type HoldStatus } from './Hold.js';
import { MAX_MONEY_MINOR, Money } from '../value-objects/Money.js';
import { IdempotencyKey } from '../value-objects/IdempotencyKey.js';
import { UuidId } from '../value-objects/UuidId.js';

export type ItemType = 'single' | 'group';
export const MAX_CONTRIBUTION_TARGET_MULTIPLE = 5; // shortcut: constant, not the MAX_CONTRIBUTION_TARGET_MULTIPLE env var; add the env var when an operator needs another value
const ITEM_DESCRIPTION_MAX = 1000; // a few paragraphs of notes (size, colour, where to buy); bounds stored input
const MAX_URL_LENGTH = 2048; // the de facto browser/CDN limit; bounds stored input

export type ItemEdit = { title: string; quantity: number; priceMinor: number | null; url: string | null; description: string | null };

export type ItemStatus = 'available' | 'held' | 'purchased';

const sumMinor = (contributions: readonly Contribution[]): number => contributions.reduce((sum, c) => sum + c.amount.amountMinor, 0);

/** Trims the ends only, so inner line breaks survive; a blank description is none. */
export function cleanDescription(description: string | null | undefined): string | null {
  return description?.trim() || null;
}

function isNonNegativeInteger(value: number): boolean {
  return Number.isInteger(value) && value >= 0;
}

function isHttpsUrl(url: string): boolean {
  if (url.length > MAX_URL_LENGTH) return false;
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

export class Item {
  /**
   * Enforces the entity's invariants, so no construction path — factory or
   * reconstitution from persisted rows — can produce an invalid Item. Titles
   * are validated for blankness against their trimmed content, but the
   * stored value is not itself normalized here: normalization (trimming)
   * belongs to the factories, which clean what a caller supplied, whereas
   * these checks state what an Item *is*.
   */
  private constructor(
    readonly id: UuidId,
    readonly wishlistId: UuidId,
    readonly type: ItemType,
    readonly title: string,
    readonly quantity: number,
    readonly url: string | null,
    readonly priceMinor: number | null,
    readonly description: string | null,
    private _seq: number,
    private readonly asOf: Date,
    private _holds: Hold[],
    private _contributions: Contribution[],
  ) {
    if (title.trim().length === 0) throw new DomainValidationError('Item title must not be empty');
    if (title.length > 120) throw new DomainValidationError('Item title must be at most 120 characters');
    if (type !== 'single' && type !== 'group') throw new DomainValidationError('Item type must be "single" or "group"');
    if (!Number.isInteger(quantity) || quantity < 1) throw new DomainValidationError('Item quantity must be a positive integer');
    if (url !== null && !isHttpsUrl(url)) throw new DomainValidationError(`Item URL must be an https URL of at most ${MAX_URL_LENGTH} characters`);
    if (priceMinor !== null && (!Number.isSafeInteger(priceMinor) || priceMinor < 1 || priceMinor > MAX_MONEY_MINOR)) {
      throw new DomainValidationError('Item price must be a positive whole number of minor units within the limit');
    }
    if (description !== null && description.length > ITEM_DESCRIPTION_MAX) {
      throw new DomainValidationError(`Item description must be at most ${ITEM_DESCRIPTION_MAX} characters`);
    }
    if (type === 'group' && (priceMinor === null || quantity !== 1)) throw new DomainValidationError('A group gift is one unit with a price');
    if (!isNonNegativeInteger(_seq)) throw new DomainValidationError('Item seq must be a non-negative integer');
    if ([..._holds, ..._contributions].some((member) => member.itemId.value !== id.value)) {
      throw new DomainValidationError('A hold or contribution belongs to another item');
    }
    if (sumMinor(_contributions) > MAX_MONEY_MINOR) throw new DomainValidationError('Pledges on an item total more than the limit');
  }

  static createSingle(props: {
    id: string; wishlistId: string; title: string; quantity?: number; url?: string | null; priceMinor?: number | null; description?: string | null; asOf: Date;
  }): Item {
    return new Item(
      UuidId.from(props.id), UuidId.from(props.wishlistId), 'single', props.title.trim(), props.quantity ?? 1,
      props.url?.trim() ?? null, props.priceMinor ?? null, cleanDescription(props.description), 0, new Date(props.asOf.getTime()), [], [],
    );
  }

  static createGroup(props: { id: string; wishlistId: string; title: string; priceMinor: number; url?: string | null; description?: string | null; asOf: Date }): Item {
    return new Item(
      UuidId.from(props.id), UuidId.from(props.wishlistId), 'group', props.title.trim(), 1,
      props.url?.trim() ?? null, props.priceMinor, cleanDescription(props.description), 0, new Date(props.asOf.getTime()), [], [],
    );
  }

  /**
   * Reconstructs an Item from persisted fields. `type` stays a `string` so
   * infrastructure can pass `row.type` straight through; the constructor
   * rejects anything but a known type, so the cast below weakens nothing.
   * `asOf` is the instant its aggregate was loaded at; `holds` and
   * `contributions` are this item's own.
   */
  static reconstitute(props: {
    id: string; wishlistId: string; type: string; title: string; quantity: number;
    url?: string | null; priceMinor?: number | null; description?: string | null; seq: number;
    asOf: Date; holds?: readonly Hold[]; contributions?: readonly Contribution[];
  }): Item {
    return new Item(
      UuidId.from(props.id), UuidId.from(props.wishlistId), props.type as ItemType,
      props.title, props.quantity, props.url ?? null, props.priceMinor ?? null, props.description ?? null, props.seq,
      new Date(props.asOf.getTime()), [...(props.holds ?? [])], [...(props.contributions ?? [])],
    );
  }

  /**
   * The seq this item's stream is at, from `item_state.seq`. Appends must
   * use the `expectedSeq` a command hands back for the store's optimistic check
   * (ADR-0010) to accept them.
   */
  get seq(): number {
    return this._seq;
  }

  get holds(): readonly Hold[] {
    return this._holds;
  }

  get contributions(): readonly Contribution[] {
    return this._contributions;
  }

  /** A copy with the edited details, cleaned as the factories do; its kind, stream, holds and pledges carry over, and the constructor refuses what an item may not be. */
  edited(edit: ItemEdit): Item {
    return new Item(
      this.id, this.wishlistId, this.type, edit.title.trim(), edit.quantity, edit.url?.trim() || null, edit.priceMinor,
      cleanDescription(edit.description), this._seq, this.asOf, [...this._holds], [...this._contributions],
    );
  }

  /** Whether this item decides at `at`: its aggregate's instant, set when it was built or loaded. */
  isLoadedAt(at: Date): boolean {
    return this.asOf.getTime() === at.getTime();
  }

  findHold(holdId: string): Hold | null {
    return this._holds.find((hold) => hold.id.value === holdId) ?? null;
  }

  findHoldWithKey(idempotencyKey: string): Hold | null {
    const key = IdempotencyKey.from(idempotencyKey).value;
    return this._holds.find((hold) => hold.idempotencyKey.value === key) ?? null;
  }

  findContributionWithKey(idempotencyKey: string): Contribution | null {
    const key = IdempotencyKey.from(idempotencyKey).value;
    return this._contributions.find((c) => c.idempotencyKey.value === key) ?? null;
  }

  /**
   * Holds still active at its load instant. The counts and the owner's details both read these, so they can't disagree.
   * Re-checked at `asOf` rather than trusted from the load: only `statusAt` defines a hold's state.
   */
  activeHolds(): readonly Hold[] {
    return this._holds.filter((hold) => hold.statusAt(this.asOf) === 'active');
  }

  /** Holds bought, and not undone, at its load instant; re-checked at `asOf` like `activeHolds`. */
  purchasedHolds(): readonly Hold[] {
    return this._holds.filter((hold) => hold.statusAt(this.asOf) === 'purchased');
  }

  /** Units bought on its purchased holds. Derived, never stored. */
  purchasedCount(): number {
    return this.purchasedHolds().reduce((sum, hold) => sum + (hold.purchasedUnits ?? 0), 0);
  }

  /** Units someone holds or has bought: a purchased hold's unbought units are free again. */
  committedUnits(): number {
    return this.activeHolds().reduce((sum, hold) => sum + hold.units, 0) + this.purchasedCount();
  }

  /** Units no one holds or has bought. Never negative: quantity may drop below what is already committed (ADR-0019). */
  availableUnits(): number {
    return Math.max(0, this.quantity - this.committedUnits());
  }

  /** Whether no guest has ever acted on it: its stream has no events, even a released hold's (ADR-0017). */
  canBeDeleted(): boolean {
    return this._seq === 0;
  }

  status(): ItemStatus {
    if (this.availableUnits() > 0) return 'available';
    return this.purchasedCount() >= this.quantity ? 'purchased' : 'held';
  }

  /**
   * Decides whether `units` are free, mints the Hold — its id and secret
   * belong to a hold that does not exist yet, so they are not the caller's
   * to supply — and the event recording it, then advances this item's
   * stream, adding the hold to its own. It decides at the item's `asOf`.
   * Reach it through `Wishlist.holdItem`, which authorizes the caller;
   * application code never calls this directly.
   *
   * Collaborators are structural types: domain/ may not import
   * application/ (ADR-0012), and the application layer's TokenGenerator and
   * Hasher already satisfy these shapes.
   */
  placeHold(
    props: { sessionHash: string; idempotencyKey: string; durationMs: number; guestPiiRef: string; units: number },
    tokens: { generateEntityId(): string; generateHoldSecret(): string },
    hasher: { hash(value: string): string },
  ): { hold: Hold; event: ItemHeldEvent; expectedSeq: number } {
    // Group gifts take pledges, never holds; the UI never offers one.
    if (this.type === 'group') throw new ItemUnavailableError(this.id.value);

    // Built before the availability check so the Hold's own constructor refuses a units value that is not a positive whole number.
    const hold = Hold.create({
      id: tokens.generateEntityId(),
      itemId: this.id.value,
      secret: tokens.generateHoldSecret(),
      sessionHash: props.sessionHash,
      idempotencyKey: props.idempotencyKey,
      guestPiiRef: props.guestPiiRef,
      units: props.units,
      expiresAt: new Date(this.asOf.getTime() + props.durationMs),
      at: this.asOf,
    });
    if (hold.units > this.availableUnits()) throw new ItemUnavailableError(this.id.value);
    const event: ItemHeldEvent = {
      type: 'ItemHeld',
      v: 1,
      itemId: hold.itemId.value,
      holdId: hold.id.value,
      secretHash: hasher.hash(hold.secret.value),
      sessionHash: hold.sessionHash.value,
      idempotencyKey: hold.idempotencyKey.value,
      piiRef: hold.guestPiiRef?.value ?? null, // events keep their original key
      units: hold.units,
      expiresAt: hold.expiresAt.toISOString(),
      occurredAt: this.asOf.toISOString(),
    };
    this._holds.push(hold);
    return { hold, event, expectedSeq: this.recordEvent() };
  }

  /**
   * Holds `units` and buys all of them in one step, for a guest who is
   * buying now. `placeHold` decides availability; `purchaseHold` then buys
   * every unit held. Reach it through `Wishlist.buyItem`.
   */
  placePurchasedHold(
    props: { sessionHash: string; idempotencyKey: string; durationMs: number; guestPiiRef: string; units: number },
    tokens: { generateEntityId(): string; generateHoldSecret(): string },
    hasher: { hash(value: string): string },
  ): { hold: Hold; events: [ItemHeldEvent, ItemPurchasedEvent]; expectedSeq: number } {
    const held = this.placeHold(props, tokens, hasher);
    const purchased = this.purchaseHold(held.hold, held.hold.units);
    // Both events are appended in one call at the seq before the first, since recordEvent advanced once per event.
    return { hold: purchased.hold, events: [held.event, purchased.event], expectedSeq: held.expectedSeq };
  }

  /** The sum of its pledges. Derived, never stored. */
  pledgedTotal(): Money {
    return Money.usd(sumMinor(this._contributions));
  }

  /**
   * A guest's pledge toward a group gift. Overfunding is allowed up to
   * `MAX_CONTRIBUTION_TARGET_MULTIPLE` times the price per pledge (ADR-0047),
   * and the item's total stays within `MAX_MONEY_MINOR` (ADR-0061). It
   * decides at the item's `asOf` and adds the pledge to its own. Reach it
   * through `Wishlist.pledge`, which authorizes the item.
   */
  pledge(
    props: { amountMinor: number; sessionHash: string; idempotencyKey: string; guestPiiRef: string; ownerPiiRef?: string },
    idGenerator: { generateEntityId(): string },
  ): { contribution: Contribution; event: ContributionPledgedEvent; expectedSeq: number } {
    if (this.type !== 'group') throw new ItemUnavailableError(this.id.value);
    // A group always has a price (the constructor enforces it); `?? 0` only satisfies the type.
    const max = (this.priceMinor ?? 0) * MAX_CONTRIBUTION_TARGET_MULTIPLE;
    if (!Number.isSafeInteger(props.amountMinor) || props.amountMinor > max) {
      throw new ContributionAmountError(this.id.value);
    }
    // ADR-0061: the guard bounds the total too, so pledgedTotal() is always a valid Money.
    if (this.pledgedTotal().amountMinor + props.amountMinor > MAX_MONEY_MINOR) throw new ContributionAmountError(this.id.value);
    const contribution = Contribution.create({
      id: idGenerator.generateEntityId(),
      itemId: this.id.value,
      amount: Money.usd(props.amountMinor),
      sessionHash: props.sessionHash,
      idempotencyKey: props.idempotencyKey,
      guestPiiRef: props.guestPiiRef,
      ownerPiiRef: props.ownerPiiRef,
      pledgedAt: this.asOf,
    });
    const event: ContributionPledgedEvent = {
      type: 'ContributionPledged',
      v: 1,
      itemId: this.id.value,
      contributionId: contribution.id.value,
      amountMinor: props.amountMinor,
      sessionHash: contribution.sessionHash.value,
      idempotencyKey: contribution.idempotencyKey.value,
      piiRef: contribution.guestPiiRef.value, // events keep their original key
      ownerPiiRef: contribution.ownerPiiRef?.value,
      occurredAt: this.asOf.toISOString(),
    };
    this._contributions.push(contribution);
    return { contribution, event, expectedSeq: this.recordEvent() };
  }

  /** The state of one of its holds, at the instant it was loaded at. Throws HoldNotFoundError for a hold it did not load. */
  holdStatus(hold: Hold): HoldStatus {
    return this.ownHold(hold).statusAt(this.asOf);
  }

  /** `extendHold`'s rule as a question; false for a hold it did not load. */
  canExtendHold(hold: Hold): boolean {
    return this.findHold(hold.id.value)?.canExtendAt(this.asOf) ?? false;
  }

  /** `releaseHold`'s rule as a question; false for a hold it did not load. */
  canReleaseHold(hold: Hold): boolean {
    return this.findHold(hold.id.value)?.canReleaseAt(this.asOf) ?? false;
  }

  /** `undoBuy`'s rule as a question; false for a hold it did not load. */
  canUndoBuy(hold: Hold): boolean {
    return this.findHold(hold.id.value)?.canUndoBuyAt(this.asOf) ?? false;
  }

  /** The most units `purchaseHold` would accept for `hold`, for views that cap what they offer; 0 for a hold it did not load. */
  purchasableUnits(hold: Hold): number {
    const own = this.findHold(hold.id.value);
    return own === null ? 0 : this.purchaseLimit(own);
  }

  /** `purchaseHold`'s rule as a question, for views that offer the action only when it would succeed; false for a hold it did not load. */
  canPurchaseHold(hold: Hold): boolean {
    return this.purchasableUnits(hold) > 0;
  }

  // Each hold command acts on the item's own instance of `hold`, at the item's `asOf`, and advances its stream.

  /** Reach it through `Wishlist.extendHold`, which authorizes the hold. */
  extendHold(hold: Hold, durationMs: number): { hold: Hold; event: HoldExtendedEvent; expectedSeq: number } {
    const own = this.ownHold(hold);
    const event = own.extend(this.asOf, durationMs);
    return { hold: own, event, expectedSeq: this.recordEvent() };
  }

  /** Reach it through `Wishlist.releaseHold`, which authorizes the hold. */
  releaseHold(hold: Hold): { hold: Hold; event: HoldReleasedEvent; expectedSeq: number } {
    const own = this.ownHold(hold);
    const event = own.release(this.asOf);
    return { hold: own, event, expectedSeq: this.recordEvent() };
  }

  /** Reach it through `Wishlist.undoBuy`, which authorizes the hold. */
  undoBuy(hold: Hold): { hold: Hold; event: BuyUndoneEvent; expectedSeq: number } {
    const own = this.ownHold(hold);
    const event = own.undoBuy(this.asOf);
    return { hold: own, event, expectedSeq: this.recordEvent() };
  }

  /**
   * Buys `units` of the hold; units not bought
   * go back to other guests. Reach it through `Wishlist.purchaseHold`,
   * which authorizes the hold.
   */
  purchaseHold(hold: Hold, units: number): { hold: Hold; event: ItemPurchasedEvent; expectedSeq: number } {
    const own = this.ownHold(hold);
    const limit = this.purchaseLimit(own);
    const status = own.statusAt(this.asOf);
    // Only a hold still active, or lapsed but not ended, can be bought; any other status has already ended.
    if (status !== 'active' && status !== 'expired') throw new HoldNotActiveError(own.id.value);
    if (limit === 0) throw new HoldLapsedError(this.id.value);
    own.assertCovers(units);
    // Within the units held but beyond the units free: another guest took them since this hold lapsed.
    if (units > limit) throw new ItemUnavailableError(this.id.value);
    const event = own.markPurchased(this.asOf, units);
    return { hold: own, event, expectedSeq: this.recordEvent() };
  }

  /**
   * The most units `purchaseHold` accepts for its own instance of `hold`.
   * An active hold's units are already its own. An expired one may still be
   * bought, so a guest who bought the gift after their hold lapsed need not
   * re-hold it — but only up to the units still free, or they would be
   * buying units someone else now holds.
   */
  private purchaseLimit(own: Hold): number {
    const status = own.statusAt(this.asOf);
    if (status === 'active') return own.units;
    if (status === 'expired') return Math.min(own.units, this.availableUnits());
    return 0;
  }

  /** Its own instance of `hold`; HoldNotFoundError when it did not load it. */
  private ownHold(hold: Hold): Hold {
    const own = this.findHold(hold.id.value);
    if (!own) throw new HoldNotFoundError(hold.id.value);
    return own;
  }

  /**
   * Advances the stream by one event and returns the seq it was at — the
   * value to append against. Every command on a hold of this item records
   * through here, since they all share the item's stream (ADR-0008).
   */
  private recordEvent(): number {
    const expectedSeq = this._seq;
    this._seq += 1;
    return expectedSeq;
  }
}
