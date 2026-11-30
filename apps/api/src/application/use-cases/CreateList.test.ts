import { describe, expect, it } from 'vitest';
import { CreateList } from './CreateList.js';
import { SequentialTokenGenerator } from '../test-fakes/SequentialTokenGenerator.js';
import { FixedClock } from '../test-fakes/FixedClock.js';
import { inMemoryPersistence } from '../test-fakes/InMemoryRepositories.js';
import { PlainSecretComparer } from '../test-fakes/PlainSecretComparer.js';
import { DomainValidationError, InvalidCreateSecretError } from '../../domain/errors.js';

const NOW = new Date('2026-01-01T00:00:00Z');

function makeUseCase() {
  const { wishlists, unitOfWork } = inMemoryPersistence();
  const useCase = new CreateList(unitOfWork, new SequentialTokenGenerator(), new FixedClock(NOW), new PlainSecretComparer(), 'right');
  return { useCase, wishlists };
}

describe('CreateList', () => {
  it('creates an empty wishlist, returning its slug, owner token and the chosen key', async () => {
    const { useCase, wishlists } = makeUseCase();

    const result = await useCase.execute({ listTitle: 'Baby Shower', createSecret: 'right', key: 'guest-key-1' });

    expect(result).toEqual({ slug: 'slug-1', ownerToken: 'owner-token-1', key: 'guest-key-1' });
    const persistedWishlist = await wishlists.findBySlug('slug-1', NOW);
    expect(persistedWishlist?.title).toBe('Baby Shower');
    expect(persistedWishlist?.items).toEqual([]);
  });

  it('stores the chosen key, trimmed', async () => {
    const { useCase, wishlists } = makeUseCase();

    const result = await useCase.execute({ listTitle: 'L', createSecret: 'right', key: ' guest-key-7 ' });

    expect(result.key).toBe('guest-key-7');
    expect((await wishlists.findBySlug('slug-1', NOW))?.key.value).toBe('guest-key-7');
  });

  it('refuses a key the generator could not have made, persisting nothing', async () => {
    const { useCase, wishlists } = makeUseCase();

    await expect(useCase.execute({ listTitle: 'L', createSecret: 'right', key: 'my-own-words' })).rejects.toThrow(DomainValidationError);
    expect(await wishlists.findBySlug('slug-1', NOW)).toBeNull();
  });

  it('accepts a sent secret with surrounding whitespace', async () => {
    const { useCase } = makeUseCase();

    await expect(useCase.execute({ listTitle: 'L', createSecret: ' right\n', key: 'guest-key-1' })).resolves.toMatchObject({ slug: 'slug-1' });
  });

  it.each([undefined, '', 'wrong'])('refuses creation with a missing or wrong secret (%j), persisting nothing', async (candidate) => {
    const { useCase, wishlists } = makeUseCase();

    await expect(useCase.execute({ listTitle: 'L', createSecret: candidate, key: 'guest-key-1' })).rejects.toThrow(InvalidCreateSecretError);
    expect(await wishlists.findBySlug('slug-1', NOW)).toBeNull();
  });

  it.each([undefined, '', 'anything'])('refuses every creation when no secret is configured (%j)', async (candidate) => {
    const { unitOfWork } = inMemoryPersistence();
    const useCase = new CreateList(unitOfWork, new SequentialTokenGenerator(), new FixedClock(NOW), new PlainSecretComparer(), null);

    await expect(useCase.execute({ listTitle: 'L', createSecret: candidate, key: 'guest-key-1' })).rejects.toThrow(InvalidCreateSecretError);
  });

  it('stores each payment handle given at creation under a new id', async () => {
    const { useCase, wishlists } = makeUseCase();

    await useCase.execute({ listTitle: 'L', createSecret: 'right', venmoHandle: 'my-venmo', zelleHandle: 'me@example.com', key: 'guest-key-1' });

    const persisted = await wishlists.findBySlug('slug-1', NOW);
    expect(persisted?.paymentMethods.venmoHandle).toBe('my-venmo');
    expect(persisted?.paymentMethods.zelleHandle).toBe('me@example.com');
    // The list takes the first id, so the handles take the next two.
    expect(persisted?.paymentMethods.venmo?.id.value).toBe('00000000-0000-7000-8000-000000000002');
    expect(persisted?.paymentMethods.zelle?.id.value).toBe('00000000-0000-7000-8000-000000000003');
  });

  it('creates no handle for a method sent null', async () => {
    const { useCase, wishlists } = makeUseCase();

    await useCase.execute({ listTitle: 'L', createSecret: 'right', venmoHandle: null, zelleHandle: null, key: 'guest-key-1' });

    expect((await wishlists.findBySlug('slug-1', NOW))?.paymentMethods.isEmpty()).toBe(true);
  });

  it('stores a Venmo handle alone when Zelle is sent null', async () => {
    const { useCase, wishlists } = makeUseCase();

    await useCase.execute({ listTitle: 'L', createSecret: 'right', venmoHandle: 'my-venmo', zelleHandle: null, key: 'guest-key-1' });

    const persisted = await wishlists.findBySlug('slug-1', NOW);
    expect(persisted?.paymentMethods.venmoHandle).toBe('my-venmo');
    expect(persisted?.paymentMethods.zelle).toBeNull();
  });

  it('stores a Zelle handle alone when Venmo is sent null', async () => {
    const { useCase, wishlists } = makeUseCase();

    await useCase.execute({ listTitle: 'L', createSecret: 'right', venmoHandle: null, zelleHandle: 'me@example.com', key: 'guest-key-1' });

    const persisted = await wishlists.findBySlug('slug-1', NOW);
    expect(persisted?.paymentMethods.zelleHandle).toBe('me@example.com');
    expect(persisted?.paymentMethods.venmo).toBeNull();
  });

  it('stores the list description given at creation', async () => {
    const { useCase, wishlists } = makeUseCase();

    await useCase.execute({ listTitle: 'L', createSecret: 'right', listDescription: 'Ship to 1 Main St', key: 'guest-key-1' });

    expect((await wishlists.findBySlug('slug-1', NOW))?.description).toBe('Ship to 1 Main St');
  });

  it('refuses a blank Venmo handle instead of creating the list without one, persisting nothing', async () => {
    const { useCase, wishlists } = makeUseCase();

    await expect(useCase.execute({ listTitle: 'L', createSecret: 'right', venmoHandle: '  ', key: 'guest-key-1' })).rejects.toThrow(DomainValidationError);
    expect(await wishlists.findBySlug('slug-1', NOW)).toBeNull();
  });
});
