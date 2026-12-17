import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Wishlist } from '../../../domain/entities/Wishlist.js';
import { Item } from '../../../domain/entities/Item.js';
import { aWishlist } from '../../test-fakes/builders.js';
import { ItemHasGuestHistoryError, WishlistNotFoundError } from '../../../domain/errors.js';
import {
  ITEM_A, ITEM_B, LIST_A, NOW, SESSION,
  holdFixture, later, seedTwoLists, type PersistenceFactory, type PersistenceFixture,
} from './fixture.js';

const PII_REF = '00000000-0000-7000-8000-00000000aaaa';
const LIST_C = '55555555-5555-7555-8555-555555555500';
const ITEM_C1 = '55555555-5555-7555-8555-555555555501';
const ITEM_C2 = '55555555-5555-7555-8555-555555555502';
const ITEM_A2 = '33333333-3333-7333-8333-333333333334';

export function describeWishlistRepositoryContract(adapter: string, factory: PersistenceFactory): void {
  describe(`WishlistRepository contract (${adapter})`, () => {
    let fx: PersistenceFixture;
    beforeEach(async () => { fx = await factory(); await seedTwoLists(fx.wishlists); });
    afterEach(async () => { await fx.dispose(); });

    it('loads the whole aggregate by slug and by id, item included', async () => {
      for (const loaded of [await fx.wishlists.findBySlug('list-a', NOW), await fx.wishlists.findById(LIST_A, NOW)]) {
        expect(loaded?.id.value).toBe(LIST_A);
        expect(loaded?.title).toBe('List A');
        expect(loaded?.items[0]?.id.value).toBe(ITEM_A);
        expect(loaded?.items[0]?.seq).toBe(0);
        expect(loaded?.purchasedCountOf(ITEM_A)).toBe(0);
      }
    });

    it("save stores a moved item's place, so the next load has the new order", async () => {
      const list = Wishlist.create({ id: LIST_C, slug: 'list-c', title: 'List C', ownerToken: 'owner-c', key: 'key-c', asOf: NOW });
      const ids = [ITEM_C1, ITEM_C2];
      let next = 0;
      for (const title of ['Stroller', 'Crib']) list.addItem({ type: 'single', title }, { generateEntityId: () => ids[next++] });
      await fx.wishlists.insert(list);
      const loaded = (await fx.wishlists.findById(LIST_C, NOW))!;
      expect(loaded.items.map((i) => i.id.value)).toEqual([ITEM_C2, ITEM_C1]);

      loaded.moveItem(ITEM_C1, 'top');
      await fx.wishlists.save(loaded);

      expect((await fx.wishlists.findById(LIST_C, NOW))?.items.map((i) => i.id.value)).toEqual([ITEM_C1, ITEM_C2]);
    });

    it("saving one list's new order leaves another list's order as it was", async () => {
      const gift = (id: string, listId: string, title: string) => Item.reconstitute({ id, wishlistId: listId, type: 'single', title, quantity: 1, seq: 0, asOf: NOW });
      const LIST_D = '55555555-5555-7555-8555-555555555600';
      const D_IDS = ['55555555-5555-7555-8555-555555555602', '55555555-5555-7555-8555-555555555601'];
      const list = (id: string, slug: string, items: Item[]) => Wishlist.reconstitute({ theme: 'storybook', id, slug, title: slug, ownerToken: 'o', key: `k-${slug}`, keyGen: 1, asOf: NOW, items });
      await fx.wishlists.insert(list(LIST_C, 'list-c', [gift(ITEM_C1, LIST_C, 'One'), gift(ITEM_C2, LIST_C, 'Two')]));
      await fx.wishlists.insert(list(LIST_D, 'list-d', [gift(D_IDS[0], LIST_D, 'Three'), gift(D_IDS[1], LIST_D, 'Four')]));
      const c = (await fx.wishlists.findById(LIST_C, NOW))!;

      c.moveItem(ITEM_C2, 'top');
      await fx.wishlists.save(c);

      expect((await fx.wishlists.findById(LIST_D, NOW))?.items.map((i) => i.id.value)).toEqual(D_IDS);
    });

    it('returns null for an unknown slug or id', async () => {
      expect(await fx.wishlists.findBySlug('no-such-list', NOW)).toBeNull();
      expect(await fx.wishlists.findById('00000000-0000-7000-8000-999999999999', NOW)).toBeNull();
      expect(await fx.wishlists.findAccessBySlug('no-such-list')).toBeNull();
    });

    it('looks a list up by slug for just its id and key generation', async () => {
      await fx.wishlists.insert(Wishlist.reconstitute({ theme: 'storybook', id: LIST_C, slug: 'list-c', title: 'List C', ownerToken: 'o', key: 'k-c', keyGen: 3, asOf: NOW, items: [] }));
      expect(await fx.wishlists.findAccessBySlug('list-c')).toEqual({ id: LIST_C, keyGen: 3 });
    });

    it('loads every hold on the list, whatever its state, and none from another list', async () => {
      const mine = [holdFixture(), holdFixture({ purchasedAt: later(-5), purchasedUnits: 1, expiresAt: later(-1) }), holdFixture({ expiresAt: later(-1) }), holdFixture({ releasedAt: later(-5) })];
      const elsewhere = holdFixture({ itemId: ITEM_B });
      for (const hold of [...mine, elsewhere]) await fx.holds.insert(hold);

      const loaded = await fx.wishlists.findById(LIST_A, NOW);

      for (const hold of mine) expect(loaded?.findHold(hold.id.value)?.id.value).toBe(hold.id.value);
      expect(loaded?.findHold(elsewhere.id.value)).toBeNull();
    });

    it('gives each item only its own holds', async () => {
      const wishlist = (await fx.wishlists.findById(LIST_A, NOW))!;
      wishlist.addItem({ type: 'single', title: 'Bib' }, { generateEntityId: () => ITEM_A2 });
      await fx.wishlists.save(wishlist);
      const onA = holdFixture();
      const onA2 = holdFixture({ itemId: ITEM_A2 });
      for (const hold of [onA, onA2]) await fx.holds.insert(hold);

      const loaded = await fx.wishlists.findById(LIST_A, NOW);

      expect(loaded?.getItem(ITEM_A).holds.map((h) => h.id.value)).toEqual([onA.id.value]);
      expect(loaded?.getItem(ITEM_A2).holds.map((h) => h.id.value)).toEqual([onA2.id.value]);
    });

    it('decides availability from what it loaded: held until the hold lapses, then available', async () => {
      await fx.holds.insert(holdFixture({ expiresAt: later(60_000) }));

      const atExpiry = await fx.wishlists.findById(LIST_A, later(60_000));
      const justAfter = await fx.wishlists.findById(LIST_A, later(60_001));

      expect(atExpiry?.itemStatus(ITEM_A)).toBe('held');
      expect(justAfter?.itemStatus(ITEM_A)).toBe('available');
    });

    it('save writes each item\'s seq exactly as the domain left it', async () => {
      const hold = holdFixture();
      await fx.holds.insert(hold);
      const wishlist = (await fx.wishlists.findById(LIST_A, NOW))!;
      wishlist.extendHold(wishlist.findHold(hold.id.value)!, 60_000);
      wishlist.releaseHold(wishlist.findHold(hold.id.value)!);

      await fx.wishlists.save(wishlist);

      expect((await fx.wishlists.findById(LIST_A, NOW))?.items[0]?.seq).toBe(2);
    });

    it('saves an undone buy through wishlists.save, and the hold reloads as undone', async () => {
      const hold = holdFixture();
      await fx.holds.insert(hold);
      const bought = (await fx.wishlists.findById(LIST_A, NOW))!;
      bought.purchaseHold(bought.findHold(hold.id.value)!, 1);
      await fx.wishlists.save(bought);
      const undoneAt = later(1_000);
      const undoing = (await fx.wishlists.findById(LIST_A, undoneAt))!;
      undoing.undoBuy(undoing.findHold(hold.id.value)!);

      await fx.wishlists.save(undoing);

      const reloaded = (await fx.wishlists.findById(LIST_A, undoneAt))!;
      const stored = reloaded.findHold(hold.id.value)!;
      expect(reloaded.holdStatus(stored)).toBe('buyUndone');
      expect(stored.buyUndoneAt).toEqual(undoneAt);
    });

    it('save persists a purchase, the hold and the item\'s seq together, so it counts on the next load', async () => {
      const hold = holdFixture();
      await fx.holds.insert(hold);
      const wishlist = (await fx.wishlists.findById(LIST_A, NOW))!;
      wishlist.purchaseHold(wishlist.findHold(hold.id.value)!, 1);

      await fx.wishlists.save(wishlist);

      const reloaded = await fx.wishlists.findById(LIST_A, NOW);
      expect(reloaded?.items[0]?.seq).toBe(1);
      expect(reloaded?.purchasedCountOf(ITEM_A)).toBe(1);
      expect(reloaded?.itemStatus(ITEM_A)).toBe('purchased');
    });

    it('save persists the purchase of an expired hold', async () => {
      const hold = holdFixture({ expiresAt: later(-1) });
      await fx.holds.insert(hold);
      const wishlist = (await fx.wishlists.findById(LIST_A, NOW))!;
      wishlist.purchaseHold(wishlist.findHold(hold.id.value)!, 1);

      await fx.wishlists.save(wishlist);

      expect((await fx.wishlists.findById(LIST_A, NOW))?.purchasedCountOf(ITEM_A)).toBe(1);
    });

    it('save persists an extension: the new expiry and when it was extended', async () => {
      const hold = holdFixture();
      await fx.holds.insert(hold);
      const wishlist = (await fx.wishlists.findById(LIST_A, NOW))!;
      wishlist.extendHold(wishlist.findHold(hold.id.value)!, 30_000);

      await fx.wishlists.save(wishlist);

      const stored = (await fx.wishlists.findById(LIST_A, NOW))?.findHold(hold.id.value);
      expect(stored?.expiresAt).toEqual(later(90_000));
      expect(stored?.extendedAt).toEqual(NOW);
    });

    it('save persists a release, so the item is available on the next load', async () => {
      const hold = holdFixture();
      await fx.holds.insert(hold);
      const wishlist = (await fx.wishlists.findById(LIST_A, NOW))!;
      wishlist.releaseHold(wishlist.findHold(hold.id.value)!);

      await fx.wishlists.save(wishlist);

      const reloaded = await fx.wishlists.findById(LIST_A, NOW);
      expect(reloaded?.findHold(hold.id.value)?.releasedAt).toEqual(NOW);
      expect(reloaded?.itemStatus(ITEM_A)).toBe('available');
    });

    it('save inserts a hold the aggregate placed', async () => {
      const guestPiiRef = '00000000-0000-7000-8000-888888888888';
      await fx.seedGuestPii(guestPiiRef);
      const wishlist = (await fx.wishlists.findById(LIST_A, NOW))!;
      const { hold } = wishlist.holdItem(
        { itemId: ITEM_A, sessionHash: SESSION, idempotencyKey: 'idem-placed', durationMs: 60_000, guestPiiRef, units: 1 },
        { generateEntityId: () => '00000000-0000-7000-8000-777777777777', generateHoldSecret: () => 'secret-placed' },
        { hash: (value) => `hashed-${value}` },
      );

      await fx.wishlists.save(wishlist);

      const reloaded = await fx.wishlists.findById(LIST_A, NOW);
      expect(reloaded?.findHold(hold.id.value)?.expiresAt).toEqual(later(60_000));
      expect(reloaded?.itemStatus(ITEM_A)).toBe('held');
    });

    it('counts neither a released nor an expired hold, nor a purchase on another list', async () => {
      for (const hold of [
        holdFixture({ releasedAt: later(-5) }),
        holdFixture({ expiresAt: later(-1) }),
        holdFixture({ itemId: ITEM_B, purchasedAt: later(-5), purchasedUnits: 1 }),
      ]) await fx.holds.insert(hold);

      const reloaded = await fx.wishlists.findById(LIST_A, NOW);

      expect(reloaded?.purchasedCountOf(ITEM_A)).toBe(0);
      expect(reloaded?.itemStatus(ITEM_A)).toBe('available');
    });

    it('round-trips payment methods and item fields', async () => {
      const wishlist = aWishlist().withId(LIST_C).withSlug('list-c').withTitle('C').withOwnerToken('o').withKey('k').asOf(NOW)
        .withPaymentHandles({ venmoHandle: 'my-venmo', zelleHandle: 'me@example.com' }).build();
      wishlist.addItem({ type: 'single', title: 'Crib', quantity: 2, url: 'https://shop.example/crib', priceMinor: 19999 }, { generateEntityId: () => ITEM_C1 });
      wishlist.addItem({ type: 'group', title: 'Mixer', priceMinor: 45000 }, { generateEntityId: () => ITEM_C2 });
      await fx.wishlists.insert(wishlist);

      const loaded = await fx.wishlists.findById(LIST_C, NOW);

      expect(loaded?.paymentMethods).toEqual(wishlist.paymentMethods);
      expect(loaded?.getItem(ITEM_C1)).toMatchObject({ type: 'single', quantity: 2, url: 'https://shop.example/crib', priceMinor: 19999 });
      expect(loaded?.getItem(ITEM_C2)).toMatchObject({ type: 'group', quantity: 1, priceMinor: 45000 });
    });

    describe('save after changePaymentMethods', () => {
      const NEW_ROW = '55555555-5555-7555-8555-55555555aaaa';
      const ids = { generateEntityId: () => NEW_ROW };
      const withVenmo = async () => {
        await fx.wishlists.insert(aWishlist().withId(LIST_C).withSlug('list-c').withPaymentHandles({ venmoHandle: 'my-venmo' }).asOf(NOW).build());
        return (await fx.wishlists.findById(LIST_C, NOW))!;
      };

      const insertWithBothHandles = () => fx.wishlists.insert(aWishlist().withId(LIST_C).withSlug('list-c')
        .withPaymentHandles({ venmoHandle: 'my-venmo', zelleHandle: 'me@example.com' }).asOf(NOW).build());

      it('saves a handle changed only in capitals in place, under the same row id', async () => {
        const wishlist = await withVenmo();
        const row = wishlist.paymentMethods.venmo?.id.value;
        wishlist.changePaymentMethods({ venmoHandle: 'My-Venmo', zelleHandle: null }, ids);
        await fx.wishlists.save(wishlist);

        const venmo = (await fx.wishlists.findById(LIST_C, NOW))?.paymentMethods.venmo;
        expect([venmo?.id.value, venmo?.payment.handle]).toEqual([row, 'My-Venmo']);
      });

      it('leaves both handles and their row ids as they were when neither changed', async () => {
        await insertWithBothHandles();
        const wishlist = (await fx.wishlists.findById(LIST_C, NOW))!;
        const before = wishlist.paymentMethods;
        wishlist.changePaymentMethods({ venmoHandle: 'my-venmo', zelleHandle: 'me@example.com' }, ids);
        await fx.wishlists.save(wishlist);

        expect((await fx.wishlists.findById(LIST_C, NOW))?.paymentMethods).toEqual(before);
      });

      it('saves an added handle under its new row id', async () => {
        const wishlist = await withVenmo();
        wishlist.changePaymentMethods({ venmoHandle: 'my-venmo', zelleHandle: 'me@example.com' }, ids);
        await fx.wishlists.save(wishlist);

        const zelle = (await fx.wishlists.findById(LIST_C, NOW))?.paymentMethods.zelle;
        expect([zelle?.id.value, zelle?.payment.handle]).toEqual([NEW_ROW, 'me@example.com']);
      });

      it.each([
        ['Venmo', { venmoHandle: null, zelleHandle: 'me@example.com' }],
        ['Zelle', { venmoHandle: 'my-venmo', zelleHandle: null }],
      ])('saves a cleared %s handle as none and leaves the other', async (_method, left) => {
        await insertWithBothHandles();
        const wishlist = (await fx.wishlists.findById(LIST_C, NOW))!;
        wishlist.changePaymentMethods(left, ids);
        await fx.wishlists.save(wishlist);

        const saved = (await fx.wishlists.findById(LIST_C, NOW))!.paymentMethods;
        expect({ venmoHandle: saved.venmoHandle, zelleHandle: saved.zelleHandle }).toEqual(left);
      });
    });

    it("loads a list's and an item's description as stored, line breaks included, and null when there is none", async () => {
      const wishlist = Wishlist.create({ id: LIST_C, slug: 'list-c', title: 'C', ownerToken: 'o', key: 'k', asOf: NOW, description: 'Baby shower\nsee you there' });
      wishlist.addItem({ type: 'single', title: 'Crib', description: 'White,\nwith rails' }, { generateEntityId: () => ITEM_C1 });
      wishlist.addItem({ type: 'single', title: 'Bib' }, { generateEntityId: () => ITEM_C2 });
      await fx.wishlists.insert(wishlist);

      const loaded = await fx.wishlists.findById(LIST_C, NOW);

      expect(loaded?.description).toBe('Baby shower\nsee you there');
      expect(loaded?.getItem(ITEM_C1).description).toBe('White,\nwith rails');
      expect(loaded?.getItem(ITEM_C2).description).toBeNull();
      expect((await fx.wishlists.findById(LIST_A, NOW))?.description).toBeNull();
    });

    it('insert stores the style the list has', async () => {
      await fx.wishlists.insert(Wishlist.reconstitute({ theme: 'groovy', id: LIST_C, slug: 'list-c', title: 'List C', ownerToken: 'o', key: 'k-c', keyGen: 1, asOf: NOW }));

      expect((await fx.wishlists.findById(LIST_C, NOW))?.theme).toBe('groovy');
    });

    it('save stores a changed style', async () => {
      const wishlist = (await fx.wishlists.findById(LIST_A, NOW))!;
      expect(wishlist.theme).toBe('storybook');
      wishlist.changeTheme('groovy');
      await fx.wishlists.save(wishlist);

      expect((await fx.wishlists.findById(LIST_A, NOW))?.theme).toBe('groovy');
    });

    it('save stores an edited title and description', async () => {
      const wishlist = (await fx.wishlists.findById(LIST_A, NOW))!;
      wishlist.editDetails({ title: 'Renamed', description: 'New note' });
      await fx.wishlists.save(wishlist);

      const loaded = await fx.wishlists.findById(LIST_A, NOW);
      expect([loaded?.title, loaded?.description]).toEqual(['Renamed', 'New note']);

      loaded!.editDetails({ title: 'Renamed', description: null });
      await fx.wishlists.save(loaded!);
      expect((await fx.wishlists.findById(LIST_A, NOW))?.description).toBeNull();
    });

    it("save stores an edited item's fields", async () => {
      const wishlist = (await fx.wishlists.findById(LIST_A, NOW))!;
      wishlist.editItem(ITEM_A, { title: 'Renamed', quantity: 3, priceMinor: 1200, url: 'https://shop.example/x', description: 'Grey' });
      await fx.wishlists.save(wishlist);

      expect((await fx.wishlists.findById(LIST_A, NOW))?.getItem(ITEM_A))
        .toMatchObject({ title: 'Renamed', quantity: 3, priceMinor: 1200, url: 'https://shop.example/x', description: 'Grey' });
    });

    it('save adds a new item to the top of the list, with its stream at seq 0', async () => {
      const wishlist = (await fx.wishlists.findById(LIST_A, NOW))!;
      wishlist.addItem({ type: 'single', title: 'Bib' }, { generateEntityId: () => ITEM_A2 });

      await fx.wishlists.save(wishlist);

      const reloaded = await fx.wishlists.findById(LIST_A, NOW);
      expect(reloaded?.items.map((i) => i.id.value)).toEqual([ITEM_A2, ITEM_A]);
      expect(reloaded?.getItem(ITEM_A2).seq).toBe(0);
    });

    it('save deletes an item the aggregate removed, so the next load has no trace of it', async () => {
      const wishlist = (await fx.wishlists.findById(LIST_A, NOW))!;
      wishlist.addItem({ type: 'single', title: 'Bib' }, { generateEntityId: () => ITEM_A2 });
      await fx.wishlists.save(wishlist);

      wishlist.removeItem(ITEM_A2);
      await fx.wishlists.save(wishlist);

      expect((await fx.wishlists.findById(LIST_A, NOW))?.items.map((i) => i.id.value)).toEqual([ITEM_A]);
    });

    it('save refuses to delete an item with guest history, writing nothing: the item and title are as they were', async () => {
      const item = (seq: number) => Item.reconstitute({ id: ITEM_C1, wishlistId: LIST_C, type: 'single', title: 'Pram', quantity: 1, seq, asOf: NOW });
      const list = (items: Item[]) => Wishlist.reconstitute({ theme: 'storybook', id: LIST_C, slug: 'list-c', title: 'C', ownerToken: 'o', key: 'k', keyGen: 1, asOf: NOW, items });
      await fx.wishlists.insert(list([item(1)]));

      const refused = list([]);
      refused.editDetails({ title: 'Renamed', description: null });
      await expect(fx.wishlists.save(refused)).rejects.toThrow(ItemHasGuestHistoryError);

      const loaded = await fx.wishlists.findById(LIST_C, NOW);
      expect([loaded?.title, loaded?.items.map((i) => i.id.value)]).toEqual(['C', [ITEM_C1]]);
    });

    it('save inserts a pledge the aggregate made, once: a second save inserts nothing', async () => {
      await fx.seedGuestPii(PII_REF);
      const list = aWishlist().withId(LIST_C).withSlug('list-c').withTitle('C').withOwnerToken('o').withKey('k').asOf(NOW)
        .withPaymentHandles({ venmoHandle: 'my-venmo' }).build();
      list.addItem({ type: 'group', title: 'Mixer', priceMinor: 45_000 }, { generateEntityId: () => ITEM_C2 });
      await fx.wishlists.insert(list);
      const wishlist = (await fx.wishlists.findById(LIST_C, NOW))!;
      wishlist.pledge({ itemId: ITEM_C2, amountMinor: 2_500, sessionHash: SESSION, idempotencyKey: 'p-1', guestPiiRef: PII_REF },
        { generateEntityId: () => '00000000-0000-7000-8000-888888888888' });

      await fx.wishlists.save(wishlist);
      await fx.wishlists.save(wishlist);

      expect((await fx.wishlists.findById(LIST_C, NOW))?.getItem(ITEM_C2).pledgedTotal().amountMinor).toBe(2_500);
    });

    it('gives each item only its own contributions', async () => {
      await fx.seedGuestPii(PII_REF);
      const list = aWishlist().withId(LIST_C).withSlug('list-c').withTitle('C').withOwnerToken('o').withKey('k').asOf(NOW)
        .withPaymentHandles({ venmoHandle: 'my-venmo' }).build();
      list.addItem({ type: 'group', title: 'Mixer', priceMinor: 45_000 }, { generateEntityId: () => ITEM_C1 });
      list.addItem({ type: 'group', title: 'Pram', priceMinor: 60_000 }, { generateEntityId: () => ITEM_C2 });
      await fx.wishlists.insert(list);
      const wishlist = (await fx.wishlists.findById(LIST_C, NOW))!;
      const { contribution: onC1 } = wishlist.pledge({ itemId: ITEM_C1, amountMinor: 2_500, sessionHash: SESSION, idempotencyKey: 'p-1', guestPiiRef: PII_REF },
        { generateEntityId: () => '00000000-0000-7000-8000-888888888881' });
      const { contribution: onC2 } = wishlist.pledge({ itemId: ITEM_C2, amountMinor: 1_000, sessionHash: SESSION, idempotencyKey: 'p-2', guestPiiRef: PII_REF },
        { generateEntityId: () => '00000000-0000-7000-8000-888888888882' });
      await fx.wishlists.save(wishlist);

      const loaded = await fx.wishlists.findById(LIST_C, NOW);

      expect(loaded?.getItem(ITEM_C1).contributions.map((c) => c.id.value)).toEqual([onC1.id.value]);
      expect(loaded?.getItem(ITEM_C2).contributions.map((c) => c.id.value)).toEqual([onC2.id.value]);
    });

    it('save leaves a released and an expired hold it loaded exactly as stored', async () => {
      const released = holdFixture({ releasedAt: later(-5) });
      const expired = holdFixture({ expiresAt: later(-1) });
      for (const hold of [released, expired]) await fx.holds.insert(hold);

      await fx.wishlists.save((await fx.wishlists.findById(LIST_A, NOW))!);

      const reloaded = await fx.wishlists.findById(LIST_A, NOW);
      expect(reloaded?.findHold(released.id.value)).toEqual(released);
      expect(reloaded?.findHold(expired.id.value)).toEqual(expired);
    });

    it('save refuses a list that was never inserted, and does not create it', async () => {
      const unsaved = Wishlist.create({ id: LIST_C, slug: 'list-c', title: 'C', ownerToken: 'o', key: 'k', asOf: NOW });
      unsaved.addItem({ type: 'single', title: 'Bib' }, { generateEntityId: () => ITEM_C1 });

      await expect(fx.wishlists.save(unsaved)).rejects.toThrow(WishlistNotFoundError);
      expect(await fx.wishlists.findById(LIST_C, NOW)).toBeNull();
    });
  });
}
