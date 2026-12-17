import { describe, expect, it } from 'vitest';
import { GetManageView } from './GetManageView.js';
import { BuyItem } from './BuyItem.js';
import { HoldItem } from './HoldItem.js';
import { PledgeContribution } from './PledgeContribution.js';
import { aWishlist } from '../test-fakes/builders.js';
import { inMemoryPersistence } from '../test-fakes/InMemoryRepositories.js';
import { SequentialTokenGenerator } from '../test-fakes/SequentialTokenGenerator.js';
import { FakeHasher } from '../test-fakes/FakeHasher.js';
import { FixedClock } from '../test-fakes/FixedClock.js';
import { GUEST, ITEM_ID, OTHER_ITEM_ID, T0, WISHLIST_ID } from '../test-fakes/scenarios.js';
import { WishlistNotFoundError } from '../../domain/errors.js';

const GROUP_ITEM_ID = '55555555-5555-7555-8555-555555555555';
const OWNER = { guestSession: null, owner: true };

async function setup() {
  const persistence = inMemoryPersistence();
  const clock = new FixedClock(T0);
  const wishlist = aWishlist().withId(WISHLIST_ID).withKey('the-key').withPaymentHandles({ venmoHandle: 'my-venmo', zelleHandle: 'me@example.com' })
    .withItem({ id: ITEM_ID, title: 'Stroller' }).withItem({ id: OTHER_ITEM_ID, title: 'Toaster', quantity: 2 }).build();
  wishlist.addItem({ type: 'group', title: 'Pram', priceMinor: 50_000 }, { generateEntityId: () => GROUP_ITEM_ID });
  wishlist.changeTheme('groovy');
  await persistence.wishlists.insert(wishlist);
  const tokens = new SequentialTokenGenerator();
  await new HoldItem(persistence.unitOfWork, tokens, clock, new FakeHasher(), { durationDays: 3 })
    .execute({ wishlistId: WISHLIST_ID, itemId: OTHER_ITEM_ID, idempotencyKey: 'tap-1', name: 'Ada', units: 1 }, GUEST);
  await new BuyItem(persistence.unitOfWork, tokens, clock, new FakeHasher(), { durationDays: 3 })
    .execute({ wishlistId: WISHLIST_ID, itemId: OTHER_ITEM_ID, idempotencyKey: 'buy-1', name: 'Grace', units: 1 }, GUEST);
  await new PledgeContribution(persistence.unitOfWork, tokens, clock)
    .execute({ wishlistId: WISHLIST_ID, itemId: GROUP_ITEM_ID, idempotencyKey: 'pledge-1', amountMinor: 2_500, name: 'Ada' }, GUEST);
  return new GetManageView(persistence.unitOfWork, clock);
}

describe('GetManageView', () => {
  it('shows the owner the list, its style, its key, its payment handles and each item with what editing needs', async () => {
    const shown = await (await setup()).execute({ wishlistId: WISHLIST_ID }, OWNER);

    expect(shown).toEqual({
      title: 'Baby Shower', description: null, theme: 'groovy', key: 'the-key', payment: { venmoHandle: 'my-venmo', zelleHandle: 'me@example.com' },
      items: [
        { id: GROUP_ITEM_ID, type: 'group', title: 'Pram', quantity: 1, priceMinor: 50_000, url: null, description: null, deletable: false, committedUnits: 0, purchasedUnits: 0, pledgedMinor: 2_500 },
        { id: ITEM_ID, type: 'single', title: 'Stroller', quantity: 1, priceMinor: null, url: null, description: null, deletable: true, committedUnits: 0, purchasedUnits: 0, pledgedMinor: null },
        { id: OTHER_ITEM_ID, type: 'single', title: 'Toaster', quantity: 2, priceMinor: null, url: null, description: null, deletable: false, committedUnits: 2, purchasedUnits: 1, pledgedMinor: null },
      ],
    });
  });

  it('treats a caller who is not the owner as no list', async () => {
    await expect((await setup()).execute({ wishlistId: WISHLIST_ID }, GUEST)).rejects.toThrow(WishlistNotFoundError);
  });
});
