import { describe, expect, it } from 'vitest';
import { Wishlist } from './Wishlist.js';
import { Item } from './Item.js';
import { Hold } from './Hold.js';
import { Contribution } from './Contribution.js';
import {
  DomainValidationError, HoldNotFoundError, ItemHasGuestHistoryError, ItemNotFoundError, ItemUnavailableError, NoPaymentMethodError,
} from '../errors.js';
import { PaymentMethods } from '../value-objects/PaymentMethods.js';

const WISHLIST_ID = '11111111-1111-7111-8111-111111111111';
const OTHER_WISHLIST_ID = '99999999-9999-7999-8999-999999999999';
const ITEM_ID = '33333333-3333-7333-8333-333333333333';
const OTHER_ITEM_ID = '44444444-4444-7444-8444-444444444444';
const VENMO_ROW = '66666666-6666-7666-8666-666666666666';
const SESSION = 'a'.repeat(64);
const OTHER_SESSION = 'b'.repeat(64);
const DAY = 86_400_000;
const T0 = new Date('2026-01-01T00:00:00.000Z');
const at = (ms: number) => new Date(T0.getTime() + ms);

const validProps = { id: WISHLIST_ID, slug: 'abc123', title: 'Baby Shower', ownerToken: 'owner-tok', key: 'guest-key', asOf: T0 };
const persisted = { ...validProps, keyGen: 3, theme: 'storybook' };
const tokens = (holdId = '55555555-5555-7555-8555-555555555555') => ({ generateEntityId: () => holdId, generateHoldSecret: () => 'hold-secret' });
const hasher = { hash: () => 'f'.repeat(64) };

function itemOf(wishlistId = WISHLIST_ID, overrides: { quantity?: number; seq?: number; holds?: Hold[]; asOf?: Date } = {}) {
  return Item.reconstitute({ id: ITEM_ID, wishlistId, type: 'single', title: 'Cot', quantity: 1, seq: 0, asOf: T0, ...overrides });
}

let holdCount = 0;
function holdOn(itemId: string, overrides: Partial<Parameters<typeof Hold.reconstitute>[0]> = {}): Hold {
  holdCount += 1;
  return Hold.reconstitute({
    id: `00000000-0000-7000-8000-${String(holdCount).padStart(12, '0')}`, itemId, secret: 'hold-secret', sessionHash: SESSION,
    idempotencyKey: `idem-${holdCount}`, expiresAt: at(3 * DAY), extendedAt: null, releasedAt: null, purchasedAt: null, buyUndoneAt: null, units: 1, purchasedUnits: null,
    ...overrides,
  });
}

/** A wishlist loaded at `asOf` (T0 unless given), with its one item holding the given holds. */
function loaded(options: { quantity?: number; seq?: number; holds?: Hold[]; asOf?: Date } = {}): Wishlist {
  const { holds = [], asOf = T0, ...itemOverrides } = options;
  const item = itemOf(WISHLIST_ID, { ...itemOverrides, asOf, holds });
  return Wishlist.reconstitute({ theme: 'storybook', ...validProps, asOf, keyGen: 1, items: [item] });
}

/** Every `can…` answer for `hold`, asked of a wishlist that loaded it. */
function asks(hold: Hold, options: Parameters<typeof loaded>[0] = {}) {
  const wishlist = loaded({ ...options, holds: [hold] });
  return { canExtendHold: wishlist.canExtendHold(hold), canReleaseHold: wishlist.canReleaseHold(hold), canUndoBuy: wishlist.canUndoBuy(hold), canPurchaseHold: wishlist.canPurchaseHold(hold) };
}

describe('Wishlist.create', () => {
  it('creates a wishlist with keyGen starting at 1', () => {
    const wishlist = Wishlist.create(validProps);
    expect(wishlist.id.value).toBe(WISHLIST_ID);
    expect(wishlist.slug.value).toBe('abc123');
    expect(wishlist.title).toBe('Baby Shower');
    expect(wishlist.keyGen).toBe(1);
  });

  it('wraps the bearer secrets in value objects', () => {
    const wishlist = Wishlist.create(validProps);
    expect(wishlist.ownerToken.value).toBe('owner-tok');
    expect(wishlist.key.value).toBe('guest-key');
  });

  it('trims the title', () => {
    expect(Wishlist.create({ ...validProps, title: '  Baby Shower  ' }).title).toBe('Baby Shower');
  });

  it('limits a list\'s description to 2000 characters', () => {
    expect(Wishlist.create({ ...validProps, description: 'a'.repeat(2000) }).description).toHaveLength(2000);
    expect(() => Wishlist.create({ ...validProps, description: 'a'.repeat(2001) })).toThrow('Wishlist description must be at most 2000 characters');
    expect(() => Wishlist.reconstitute({ ...persisted, description: 'a'.repeat(2001) })).toThrow('Wishlist description must be at most 2000 characters');
  });

  it('trims a description\'s ends but keeps the line breaks inside it', () => {
    expect(Wishlist.create({ ...validProps, description: '\n 1 Main St\nApt 2 \n' }).description).toBe('1 Main St\nApt 2');
    const wishlist = Wishlist.create(validProps);
    const item = wishlist.addItem({ type: 'single', title: 'Cot', description: ' a\nb ' }, { generateEntityId: () => ITEM_ID });
    expect(item.description).toBe('a\nb');
  });

  it('stores a blank description as none', () => {
    expect(Wishlist.create({ ...validProps, description: '  \n' }).description).toBeNull();
    expect(Wishlist.create(validProps).description).toBeNull();
    expect(Wishlist.reconstitute(persisted).description).toBeNull();
  });

  it('accepts a title of 120 characters and refuses 121', () => {
    expect(Wishlist.create({ ...validProps, title: 'a'.repeat(120) }).title).toHaveLength(120);
    expect(() => Wishlist.create({ ...validProps, title: 'a'.repeat(121) })).toThrow(DomainValidationError);
  });

  it('rejects an empty title, an empty secret, or a bad id', () => {
    expect(() => Wishlist.create({ ...validProps, title: '   ' })).toThrow(DomainValidationError);
    expect(() => Wishlist.create({ ...validProps, ownerToken: '' })).toThrow(DomainValidationError);
    expect(() => Wishlist.create({ ...validProps, key: '' })).toThrow(DomainValidationError);
    expect(() => Wishlist.create({ ...validProps, id: 'w1' })).toThrow(DomainValidationError);
  });

  it('starts a new list in the storybook style', () => {
    expect(Wishlist.create(validProps).theme).toBe('storybook');
  });
});

describe('Wishlist.editDetails', () => {
  const edited = () => Wishlist.create({ ...validProps, description: 'old' });

  it('replaces the title and description', () => {
    const wishlist = edited();

    wishlist.editDetails({ title: 'New title', description: 'new' });

    expect([wishlist.title, wishlist.description]).toEqual(['New title', 'new']);
  });

  it('trims the title', () => {
    const wishlist = edited();

    wishlist.editDetails({ title: '  New title ', description: 'new' });

    expect(wishlist.title).toBe('New title');
  });

  it('trims a description\'s ends but keeps the line breaks inside it', () => {
    const wishlist = edited();

    wishlist.editDetails({ title: 'New title', description: '\n 1 Main St\nApt 2 \n' });

    expect(wishlist.description).toBe('1 Main St\nApt 2');
  });

  it('stores a blank description as none', () => {
    const wishlist = edited();

    wishlist.editDetails({ title: 'New title', description: '  ' });

    expect(wishlist.description).toBeNull();
  });

  it('refuses a blank title and keeps the old details', () => {
    const wishlist = edited();

    expect(() => wishlist.editDetails({ title: '  ', description: 'new' })).toThrow(DomainValidationError);
    expect([wishlist.title, wishlist.description]).toEqual(['Baby Shower', 'old']);
  });

  it('applies the same length limits as creation', () => {
    const wishlist = edited();

    expect(() => wishlist.editDetails({ title: 'a'.repeat(121), description: 'new' })).toThrow(DomainValidationError);
    expect(() => wishlist.editDetails({ title: 'New title', description: 'a'.repeat(2001) })).toThrow(DomainValidationError);
    expect([wishlist.title, wishlist.description]).toEqual(['Baby Shower', 'old']);
  });
});

describe('Wishlist.changeTheme', () => {
  it('changes the style to groovy', () => {
    const wishlist = Wishlist.create(validProps);
    wishlist.changeTheme('groovy');
    expect(wishlist.theme).toBe('groovy');
  });

  it('refuses an unknown style, keeping the one it had', () => {
    const wishlist = Wishlist.create(validProps);
    expect(() => wishlist.changeTheme('disco')).toThrow(DomainValidationError);
    expect(wishlist.theme).toBe('storybook');
  });
});

describe('Wishlist.reconstitute', () => {
  it('refuses to rebuild a list stored with an unknown style', () => {
    expect(() => Wishlist.reconstitute({ ...persisted, theme: 'disco' })).toThrow(DomainValidationError);
  });

  it('enforces the title invariant on persisted rows too', () => {
    expect(() => Wishlist.reconstitute({ ...persisted, title: '' })).toThrow(DomainValidationError);
    expect(() => Wishlist.reconstitute({ ...persisted, title: '   ' })).toThrow(DomainValidationError);
  });

  it('restores the persisted fields as value objects', () => {
    const wishlist = Wishlist.reconstitute(persisted);
    expect(wishlist.keyGen).toBe(3);
    expect(wishlist.ownerToken.value).toBe('owner-tok');
  });

  it('has no items when none were loaded', () => {
    expect(Wishlist.reconstitute(persisted).items).toEqual([]);
  });

  it('attaches the loaded item, concurrency state and all', () => {
    const item = itemOf(WISHLIST_ID, { seq: 7 });
    const wishlist = Wishlist.reconstitute({ ...persisted, items: [item] });
    expect(wishlist.items).toEqual([item]);
    expect(wishlist.items[0].seq).toBe(7);
  });

  it('rejects an item that belongs to a different wishlist', () => {
    expect(() => Wishlist.reconstitute({ ...persisted, items: [itemOf(OTHER_WISHLIST_ID)] })).toThrow(DomainValidationError);
  });

  it('rejects an item loaded at a different instant from the wishlist', () => {
    const item = itemOf(WISHLIST_ID, { asOf: at(1) });
    expect(() => Wishlist.reconstitute({ theme: 'storybook', ...validProps, keyGen: 1, items: [item] })).toThrow(DomainValidationError);
  });

  it('keeps its own copy of the instant it was loaded at', () => {
    const asOf = at(3 * DAY);
    const wishlist = loaded({ holds: [holdOn(ITEM_ID)], asOf });
    asOf.setTime(at(3 * DAY + 1).getTime());
    expect(wishlist.itemStatus(ITEM_ID)).toBe('held');
  });
});

describe('Wishlist.addItem', () => {
  it('attaches an available item it minted the id for, owned by this wishlist', () => {
    const wishlist = Wishlist.create(validProps);
    const item = wishlist.addItem({ type: 'single', title: 'Cot' }, { generateEntityId: () => ITEM_ID });
    expect(wishlist.items).toEqual([item]);
    expect(item.id.value).toBe(ITEM_ID);
    expect(item.wishlistId.value).toBe(WISHLIST_ID);
    expect(wishlist.itemStatus(ITEM_ID)).toBe('available');
  });

  it('keeps the id and wishlist it assigned even if the caller passes its own', () => {
    const wishlist = Wishlist.create(validProps);
    const smuggled = { type: 'single' as const, title: 'Cot', id: OTHER_ITEM_ID, wishlistId: 'someone-else' };
    const item = wishlist.addItem(smuggled, { generateEntityId: () => ITEM_ID });
    expect([item.id.value, item.wishlistId.value]).toEqual([ITEM_ID, WISHLIST_ID]);
  });

  const withStrollerThenCrib = () => {
    const wishlist = Wishlist.create(validProps);
    const ids = [ITEM_ID, OTHER_ITEM_ID];
    let next = 0;
    for (const title of ['Stroller', 'Crib']) wishlist.addItem({ type: 'single', title }, { generateEntityId: () => ids[next++] });
    return wishlist;
  };

  it('puts a new item first: adding Stroller then Crib lists Crib, Stroller', () => {
    expect(withStrollerThenCrib().items.map((i) => i.title)).toEqual(['Crib', 'Stroller']);
  });

  it('makes each of several items reachable by its id', () => {
    const wishlist = withStrollerThenCrib();
    expect([wishlist.getItem(ITEM_ID).title, wishlist.getItem(OTHER_ITEM_ID).title]).toEqual(['Stroller', 'Crib']);
  });
});

describe('Wishlist.moveItem', () => {
  const ID = { A: '00000000-0000-7000-8000-000000000001', B: '00000000-0000-7000-8000-000000000002', C: '00000000-0000-7000-8000-000000000003' } as const;
  const listOf = () => Wishlist.reconstitute({
    ...persisted,
    items: (['A', 'B', 'C'] as const).map((title) => Item.reconstitute({ id: ID[title], wishlistId: WISHLIST_ID, type: 'single', title, quantity: 1, seq: 0, asOf: T0 })),
  });
  const titles = (w: Wishlist) => w.items.map((i) => i.title);

  it.each([
    ['moves C to the top: A, B, C becomes C, A, B', 'C', 'top', ['C', 'A', 'B']],
    ['moves C up: A, B, C becomes A, C, B', 'C', 'up', ['A', 'C', 'B']],
    ['moves A down: A, B, C becomes B, A, C', 'A', 'down', ['B', 'A', 'C']],
    ['moves A to the bottom: A, B, C becomes B, C, A', 'A', 'bottom', ['B', 'C', 'A']],
  ] as const)('%s', (_name, title, to, expected) => {
    const wishlist = listOf();
    wishlist.moveItem(ID[title], to);
    expect(titles(wishlist)).toEqual(expected);
  });

  it.each([
    ['A to the top', 'A', 'top'],
    ['A up', 'A', 'up'],
    ['C down', 'C', 'down'],
    ['C to the bottom', 'C', 'bottom'],
  ] as const)('leaves A, B, C as it is when moving %s', (_name, title, to) => {
    const wishlist = listOf();
    wishlist.moveItem(ID[title], to);
    expect(titles(wishlist)).toEqual(['A', 'B', 'C']);
  });

  it('refuses an item that is not on the list', () => {
    expect(() => listOf().moveItem(OTHER_ITEM_ID, 'top')).toThrow(ItemNotFoundError);
  });
});

describe('Wishlist.editItem', () => {
  it('puts the edited item back at its old position in the list order', () => {
    const second = Item.reconstitute({ id: OTHER_ITEM_ID, wishlistId: WISHLIST_ID, type: 'single', title: 'Crib', quantity: 1, seq: 0, asOf: T0 });
    const wishlist = Wishlist.reconstitute({ theme: 'storybook', ...validProps, keyGen: 1, items: [itemOf(), second] });

    const edited = wishlist.editItem(ITEM_ID, { title: 'Cot mattress', quantity: 1, priceMinor: null, url: null, description: null });

    expect(wishlist.items.map((i) => i.title)).toEqual(['Cot mattress', 'Crib']);
    expect(wishlist.getItem(ITEM_ID)).toBe(edited);
  });
});

describe('Wishlist.removeItem', () => {
  it('removes an item no guest has acted on', () => {
    const second = Item.reconstitute({ id: OTHER_ITEM_ID, wishlistId: WISHLIST_ID, type: 'single', title: 'Crib', quantity: 1, seq: 0, asOf: T0 });
    const wishlist = Wishlist.reconstitute({ theme: 'storybook', ...validProps, keyGen: 1, items: [itemOf(), second] });

    wishlist.removeItem(ITEM_ID);

    expect(wishlist.items.map((i) => i.id.value)).toEqual([OTHER_ITEM_ID]);
  });

  it('refuses to remove an item with guest history, keeping it', () => {
    const wishlist = Wishlist.reconstitute({ theme: 'storybook', ...validProps, keyGen: 1, items: [itemOf(WISHLIST_ID, { seq: 1 })] });

    expect(() => wishlist.removeItem(ITEM_ID)).toThrow(ItemHasGuestHistoryError);
    expect(wishlist.items.map((i) => i.id.value)).toEqual([ITEM_ID]);
  });
});

describe('Wishlist group gifts', () => {
  const ids = { generateEntityId: () => ITEM_ID };
  it('refuses a group gift on a list with no payment method', () => {
    const wishlist = Wishlist.create(validProps);
    expect(() => wishlist.addItem({ type: 'group', title: 'Mixer', priceMinor: 45000 }, ids)).toThrow(NoPaymentMethodError);
  });
  it('accepts a group gift once the list has a payment method', () => {
    const wishlist = Wishlist.create({ ...validProps, paymentMethods: PaymentMethods.from({ venmo: { id: VENMO_ROW, handle: 'my-venmo' }, zelle: null }) });
    expect(wishlist.addItem({ type: 'group', title: 'Mixer', priceMinor: 45000 }, ids).type).toBe('group');
  });
});

describe('Wishlist.changePaymentMethods', () => {
  const ids = { generateEntityId: () => ITEM_ID };
  const withVenmo = () => Wishlist.create({ ...validProps, paymentMethods: PaymentMethods.from({ venmo: { id: VENMO_ROW, handle: 'my-venmo' }, zelle: null }) });

  it('gives a changed handle its old row id', () => {
    const wishlist = withVenmo();
    wishlist.changePaymentMethods({ venmoHandle: 'new-venmo', zelleHandle: null }, ids);
    expect([wishlist.paymentMethods.venmo?.id.value, wishlist.paymentMethods.venmoHandle]).toEqual([VENMO_ROW, 'new-venmo']);
  });
  it('stores a Venmo handle changed only in capitals as typed, under its old row id', () => {
    const wishlist = withVenmo();
    wishlist.changePaymentMethods({ venmoHandle: 'My-Venmo', zelleHandle: null }, ids);
    expect([wishlist.paymentMethods.venmo?.id.value, wishlist.paymentMethods.venmoHandle]).toEqual([VENMO_ROW, 'My-Venmo']);
  });
  it('creates a row id for a handle the list did not have', () => {
    const wishlist = withVenmo();
    wishlist.changePaymentMethods({ venmoHandle: 'my-venmo', zelleHandle: 'me@example.com' }, ids);
    expect([wishlist.paymentMethods.zelle?.id.value, wishlist.paymentMethods.zelleHandle]).toEqual([ITEM_ID, 'me@example.com']);
  });
  it('drops a handle cleared to blank', () => {
    const wishlist = withVenmo();
    wishlist.changePaymentMethods({ venmoHandle: '  ', zelleHandle: null }, ids);
    expect(wishlist.paymentMethods.isEmpty()).toBe(true);
  });

  it('refuses to clear both handles while the list has a group gift', () => {
    const wishlist = withVenmo();
    wishlist.addItem({ type: 'group', title: 'Mixer', priceMinor: 45000 }, ids);

    expect(() => wishlist.changePaymentMethods({ venmoHandle: null, zelleHandle: null }, ids)).toThrow(NoPaymentMethodError);
  });
  it('leaves the old handles after a refused handle change', () => {
    const wishlist = withVenmo();
    wishlist.addItem({ type: 'group', title: 'Mixer', priceMinor: 45000 }, ids);

    expect(() => wishlist.changePaymentMethods({ venmoHandle: null, zelleHandle: null }, ids)).toThrow();
    expect(wishlist.paymentMethods.venmoHandle).toBe('my-venmo');
  });
  it('lets an owner clear both handles on a list without a group gift', () => {
    const wishlist = withVenmo();
    wishlist.addItem({ type: 'single', title: 'Crib' }, ids);

    wishlist.changePaymentMethods({ venmoHandle: null, zelleHandle: null }, ids);

    expect(wishlist.paymentMethods.isEmpty()).toBe(true);
  });
});

describe('Wishlist.getItem', () => {
  it('returns the attached item when the id matches', () => {
    const wishlist = loaded();
    expect(wishlist.getItem(ITEM_ID)).toBe(wishlist.items[0]);
  });

  it('throws ItemNotFoundError when no item is attached, or the id does not match', () => {
    expect(() => Wishlist.create(validProps).getItem(ITEM_ID)).toThrow(ItemNotFoundError);
    expect(() => loaded().getItem(OTHER_ITEM_ID)).toThrow(ItemNotFoundError);
  });
});

describe('Wishlist.availableUnitsOf', () => {
  it('throws ItemNotFoundError for an item the list does not own', () => {
    expect(() => loaded().availableUnitsOf(OTHER_ITEM_ID)).toThrow(ItemNotFoundError);
  });
});

describe('Wishlist.holdItem', () => {
  const props = { itemId: ITEM_ID, sessionHash: SESSION, idempotencyKey: 'idem-new', durationMs: 3 * DAY, guestPiiRef: '66666666-6666-7666-8666-666666666666', units: 1 };

  it('has the item place the hold on a free item, and returns that item with what it decided', () => {
    const wishlist = loaded({ seq: 4 });
    const { item, event, expectedSeq } = wishlist.holdItem(props, tokens(), hasher);
    expect(event.type).toBe('ItemHeld');
    expect(item).toBe(wishlist.getItem(ITEM_ID));
    expect(expectedSeq).toBe(4);
  });

  it('adds the hold to its snapshot, so the same aggregate refuses another hold on the last unit', () => {
    const wishlist = loaded();
    wishlist.holdItem(props, tokens(), hasher);
    expect(wishlist.itemStatus(ITEM_ID)).toBe('held');
    expect(() => wishlist.holdItem({ ...props, sessionHash: OTHER_SESSION, idempotencyKey: 'idem-2' }, tokens('66666666-6666-7666-8666-666666666666'), hasher))
      .toThrow(ItemUnavailableError);
  });

  it('throws ItemNotFoundError for an item not on this list', () => {
    expect(() => loaded().holdItem({ ...props, itemId: OTHER_ITEM_ID }, tokens(), hasher)).toThrow(ItemNotFoundError);
  });
});

describe('Wishlist.findHold', () => {
  it('findHold returns its own instance of a hold it loaded, whatever its state, and null for an id it did not load', () => {
    const holds = [holdOn(ITEM_ID), holdOn(ITEM_ID, { expiresAt: at(-1) }), holdOn(ITEM_ID, { releasedAt: T0 }), holdOn(ITEM_ID, { purchasedAt: T0, purchasedUnits: 1 })];
    const wishlist = loaded({ quantity: 2, holds });
    for (const hold of holds) expect(wishlist.findHold(hold.id.value)).toBe(hold);
    expect(wishlist.findHold(holdOn(ITEM_ID).id.value)).toBeNull();
  });
});

describe('Wishlist hold commands', () => {
  it('extendHold has the item decide, and returns that item with what it decided', () => {
    const hold = holdOn(ITEM_ID);
    const wishlist = loaded({ seq: 1, holds: [hold] });
    const { event, item, expectedSeq } = wishlist.extendHold(hold, 3 * DAY);
    expect(event.type).toBe('HoldExtended');
    expect(item).toBe(wishlist.getItem(ITEM_ID));
    expect(expectedSeq).toBe(1);
  });

  it('releaseHold has the item decide, and returns that item', () => {
    const hold = holdOn(ITEM_ID);
    const wishlist = loaded({ holds: [hold] });
    const { event, item } = wishlist.releaseHold(hold);
    expect(event.type).toBe('HoldReleased');
    expect(item).toBe(wishlist.getItem(ITEM_ID));
  });

  it('undoBuy has the item decide, and returns that item', () => {
    const hold = holdOn(ITEM_ID, { purchasedAt: T0, purchasedUnits: 1 });
    const wishlist = loaded({ holds: [hold] });
    const { event, item } = wishlist.undoBuy(hold);
    expect(event.type).toBe('BuyUndone');
    expect(item).toBe(wishlist.getItem(ITEM_ID));
  });

  it('purchaseHold has the item decide, and returns that item', () => {
    const hold = holdOn(ITEM_ID);
    const wishlist = loaded({ holds: [hold] });
    const { event, item } = wishlist.purchaseHold(hold, 1);
    expect(event.type).toBe('ItemPurchased');
    expect(item).toBe(wishlist.getItem(ITEM_ID));
  });

  it('passes the units of a hold through to the item', () => {
    const wishlist = loaded({ quantity: 5 });
    const { hold } = wishlist.holdItem({ itemId: ITEM_ID, sessionHash: SESSION, idempotencyKey: 'idem-new', durationMs: 3 * DAY, guestPiiRef: '66666666-6666-7666-8666-666666666666', units: 3 }, tokens(), hasher);
    expect(hold.units).toBe(3);
    expect(wishlist.purchasableUnits(hold)).toBe(3);
    expect(wishlist.purchaseHold(hold, 2).event.units).toBe(2);
    expect(wishlist.purchasableUnits(holdOn(OTHER_ITEM_ID))).toBe(0);
  });

  it("refuses a hold on another list's item with HoldNotFoundError", () => {
    expect(() => loaded().extendHold(holdOn(OTHER_ITEM_ID), DAY)).toThrow(HoldNotFoundError);
    expect(() => loaded().releaseHold(holdOn(OTHER_ITEM_ID))).toThrow(HoldNotFoundError);
    expect(() => loaded().undoBuy(holdOn(OTHER_ITEM_ID))).toThrow(HoldNotFoundError);
    expect(() => loaded().purchaseHold(holdOn(OTHER_ITEM_ID), 1)).toThrow(HoldNotFoundError);
  });
});

describe('Wishlist hold questions', () => {
  it("answers each question as the hold's item does, true or false", () => {
    const hold = holdOn(ITEM_ID);
    expect(loaded({ holds: [hold], asOf: at(3 * DAY + 1) }).holdStatus(hold)).toBe('expired');
    expect(asks(hold)).toEqual({ canExtendHold: true, canReleaseHold: true, canUndoBuy: false, canPurchaseHold: true });
    expect(asks(holdOn(ITEM_ID, { releasedAt: T0 }))).toEqual({ canExtendHold: false, canReleaseHold: false, canUndoBuy: false, canPurchaseHold: false });
    expect(asks(holdOn(ITEM_ID, { purchasedAt: T0, purchasedUnits: 1 })).canUndoBuy).toBe(true);
  });

  it("refuses a hold on another list's item: HoldNotFoundError for its status, false for every can… question", () => {
    expect(() => loaded().holdStatus(holdOn(OTHER_ITEM_ID))).toThrow(HoldNotFoundError);
    const elsewhere = holdOn(OTHER_ITEM_ID);
    const wishlist = loaded();
    expect([wishlist.canExtendHold(elsewhere), wishlist.canReleaseHold(elsewhere), wishlist.canUndoBuy(elsewhere), wishlist.canPurchaseHold(elsewhere)]).toEqual([false, false, false, false]);
  });
});

describe('Wishlist.itemStatus', () => {
  it('decides availability per item: a hold on one leaves the other available', () => {
    const second = Item.reconstitute({ id: OTHER_ITEM_ID, wishlistId: WISHLIST_ID, type: 'single', title: 'Crib', quantity: 1, seq: 0, asOf: T0 });
    const wishlist = Wishlist.reconstitute({ theme: 'storybook', ...validProps, keyGen: 1, items: [itemOf(WISHLIST_ID, { holds: [holdOn(ITEM_ID)] }), second] });
    expect(wishlist.itemStatus(ITEM_ID)).toBe('held');
    expect(wishlist.itemStatus(OTHER_ITEM_ID)).toBe('available');
  });
});

describe('Wishlist.findHoldForReplay', () => {
  it.each([
    ['expired', { expiresAt: at(-1) }],
    ['buyUndone', { purchasedAt: T0, purchasedUnits: 1, buyUndoneAt: T0 }],
  ] as const)("returns the session's own hold for a key it already used, whatever its state: %s", (_state, overrides) => {
    const hold = holdOn(ITEM_ID, { idempotencyKey: 'tap-1', ...overrides });
    expect(loaded({ holds: [hold] }).findHoldForReplay(ITEM_ID, 'tap-1', SESSION)).toBe(hold);
  });

  it("refuses another session's key with ItemUnavailableError", () => {
    const hold = holdOn(ITEM_ID, { idempotencyKey: 'tap-1' });
    expect(() => loaded({ holds: [hold] }).findHoldForReplay(ITEM_ID, 'tap-1', OTHER_SESSION)).toThrow(ItemUnavailableError);
  });

  it('returns null for a key not used on that item', () => {
    const elsewhere = Item.reconstitute({
      id: OTHER_ITEM_ID, wishlistId: WISHLIST_ID, type: 'single', title: 'Crib', quantity: 1, seq: 0, asOf: T0,
      holds: [holdOn(OTHER_ITEM_ID, { idempotencyKey: 'tap-1' })],
    });
    const here = itemOf(WISHLIST_ID, { holds: [holdOn(ITEM_ID, { idempotencyKey: 'tap-2' })] });
    const wishlist = Wishlist.reconstitute({ theme: 'storybook', ...validProps, keyGen: 1, items: [here, elsewhere] });
    expect(wishlist.findHoldForReplay(ITEM_ID, 'tap-1', SESSION)).toBeNull();
  });

  it('throws ItemNotFoundError for an item not on this list', () => {
    expect(() => loaded().findHoldForReplay(OTHER_ITEM_ID, 'tap-1', SESSION)).toThrow(ItemNotFoundError);
  });
});

describe('Wishlist.findContributionForReplay', () => {
  const pledged = Contribution.reconstitute({
    id: '77777777-7777-7777-8777-777777777777', itemId: ITEM_ID, amountMinor: 2_500, sessionHash: SESSION,
    idempotencyKey: 'p-1', guestPiiRef: '66666666-6666-7666-8666-666666666666', pledgedAt: T0,
  });
  const withPledge = () => Wishlist.reconstitute({
    theme: 'storybook', ...validProps, keyGen: 1,
    items: [Item.reconstitute({ id: ITEM_ID, wishlistId: WISHLIST_ID, type: 'group', title: 'Mixer', quantity: 1, priceMinor: 10_000, seq: 1, asOf: T0, contributions: [pledged] })],
  });

  it("returns the session's own pledge for a key it already used", () => {
    expect(withPledge().findContributionForReplay(ITEM_ID, 'p-1', SESSION)).toBe(pledged);
  });

  it("refuses another session's key with ItemUnavailableError", () => {
    expect(() => withPledge().findContributionForReplay(ITEM_ID, 'p-1', OTHER_SESSION)).toThrow(ItemUnavailableError);
  });

  it('returns null for a key not used on that item', () => {
    const here = Contribution.reconstitute({
      id: '99999999-9999-7999-8999-999999999999', itemId: ITEM_ID, amountMinor: 2_500, sessionHash: SESSION,
      idempotencyKey: 'p-2', guestPiiRef: '66666666-6666-7666-8666-666666666666', pledgedAt: T0,
    });
    const elsewhere = Contribution.reconstitute({
      id: '88888888-8888-7888-8888-888888888888', itemId: OTHER_ITEM_ID, amountMinor: 2_500, sessionHash: SESSION,
      idempotencyKey: 'p-1', guestPiiRef: '66666666-6666-7666-8666-666666666666', pledgedAt: T0,
    });
    const wishlist = Wishlist.reconstitute({
      theme: 'storybook', ...validProps, keyGen: 1,
      items: [
        Item.reconstitute({ id: ITEM_ID, wishlistId: WISHLIST_ID, type: 'group', title: 'Mixer', quantity: 1, priceMinor: 10_000, seq: 1, asOf: T0, contributions: [here] }),
        Item.reconstitute({ id: OTHER_ITEM_ID, wishlistId: WISHLIST_ID, type: 'group', title: 'Pram', quantity: 1, priceMinor: 10_000, seq: 2, asOf: T0, contributions: [elsewhere] }),
      ],
    });
    expect(wishlist.findContributionForReplay(ITEM_ID, 'p-1', SESSION)).toBeNull();
  });
});

describe('Wishlist.holdsForSession', () => {
  it("returns every hold that session placed on the list, whatever its state, and no one else's", () => {
    const mine = [holdOn(ITEM_ID), holdOn(ITEM_ID, { releasedAt: T0 }), holdOn(ITEM_ID, { expiresAt: at(-1) })];
    const theirs = holdOn(ITEM_ID, { sessionHash: OTHER_SESSION });
    const wishlist = loaded({ quantity: 4, holds: [...mine, theirs] });
    expect(wishlist.holdsForSession(SESSION)).toEqual(mine);
  });
});

describe('Wishlist.contributionsForSession', () => {
  it("returns only that session's pledges, across items", () => {
    const pledge = (id: string, itemId: string, sessionHash: string) => Contribution.reconstitute({
      id, itemId, amountMinor: 2_500, sessionHash, idempotencyKey: `k-${id}`, guestPiiRef: '66666666-6666-7666-8666-666666666666', pledgedAt: T0,
    });
    const onMixer = pledge('77777777-7777-7777-8777-777777777771', ITEM_ID, SESSION);
    const onPram = pledge('77777777-7777-7777-8777-777777777772', OTHER_ITEM_ID, SESSION);
    const theirs = pledge('77777777-7777-7777-8777-777777777773', ITEM_ID, OTHER_SESSION);
    const group = (id: string, title: string, seq: number, contributions: Contribution[]) =>
      Item.reconstitute({ id, wishlistId: WISHLIST_ID, type: 'group', title, quantity: 1, priceMinor: 10_000, seq, asOf: T0, contributions });
    const wishlist = Wishlist.reconstitute({
      theme: 'storybook', ...validProps, keyGen: 1,
      items: [group(ITEM_ID, 'Mixer', 1, [onMixer, theirs]), group(OTHER_ITEM_ID, 'Pram', 2, [onPram])],
    });
    expect(wishlist.contributionsForSession(SESSION)).toEqual([onMixer, onPram]);
  });
});
