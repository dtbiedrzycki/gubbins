import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sql, type Insertable, type Kysely } from 'kysely';
import { createDb } from './createDb.js';
import { StaleSchemaError } from './assertSchemaMatches.js';
import { migrateToLatest } from './migrate.js';
import { runMigrations } from './runMigrations.js';
import { migrations } from './migrations/index.js';
import { up } from './migrations/0001_init.js';
import type { Database, HoldsTable } from './schema.js';

const W1 = '11111111-1111-7111-8111-111111111111';
const I1 = '33333333-3333-7333-8333-333333333333';
const NOW = '2026-01-01T00:00:00.000Z';

let db: Kysely<Database>;

beforeEach(async () => {
  db = createDb(':memory:');
  await migrateToLatest(db);
  await db.insertInto('wishlists').values({ id: W1, slug: 's', title: 't', owner_token: 'o', key: 'k', key_gen: 1, created_at: NOW }).execute();
  await db.insertInto('items').values({ id: I1, wishlist_id: W1, type: 'single', title: 'Cot', quantity: 1, position: 0, created_at: NOW }).execute();
});

afterEach(async () => {
  await db.destroy();
});

function holdRow(overrides: Partial<Insertable<HoldsTable>> = {}): Insertable<HoldsTable> {
  return {
    id: '55555555-5555-7555-8555-555555555555', item_id: I1, secret: 's', session_hash: 'a'.repeat(64),
    idempotency_key: 'idem-1', units: 1, expires_at: NOW, created_at: NOW, ...overrides,
  };
}

describe('0003 items index', () => {
  it('indexes items by list and position', async () => {
    const indexes = (await sql<{ name: string }>`select name from pragma_index_list('items')`.execute(db)).rows.map((r) => r.name);
    expect(indexes).toContain('items_wishlist_position');

    const columns = (await sql<{ name: string }>`select name from pragma_index_info('items_wishlist_position') order by seqno`.execute(db)).rows.map((r) => r.name);
    expect(columns).toEqual(['wishlist_id', 'position']);
  });
});

describe('0006 guest_pii_ref', () => {
  it("moves each existing hold's and contribution's guest reference from pii_ref to guest_pii_ref", async () => {
    const PII = '66666666-6666-7666-8666-666666666666';
    const old = createDb(':memory:');
    const upTo0005 = Object.fromEntries(Object.entries(migrations).filter(([name]) => name < '0006'));
    await runMigrations(old as unknown as Kysely<unknown>, upTo0005);
    await old.insertInto('wishlists').values({ id: W1, slug: 's', title: 't', owner_token: 'o', key: 'k', key_gen: 1, created_at: NOW }).execute();
    await old.insertInto('items').values({ id: I1, wishlist_id: W1, type: 'group', title: 'Cot', price_minor: 45000, quantity: 1, position: 0, created_at: NOW }).execute();
    await old.insertInto('guest_pii').values({ id: PII, name: 'Ada', created_at: NOW }).execute();
    // Raw SQL: the typed schema only knows guest_pii_ref, and these rows predate 0006.
    await sql`insert into holds (id, item_id, secret, session_hash, idempotency_key, units, expires_at, created_at, pii_ref)
      values ('55555555-5555-7555-8555-555555555555', ${I1}, 's', ${'a'.repeat(64)}, 'idem-1', 1, ${NOW}, ${NOW}, ${PII})`.execute(old);
    await sql`insert into contributions (id, item_id, amount_minor, session_hash, idempotency_key, pii_ref, pledged_at, created_at)
      values ('77777777-7777-7777-8777-777777777777', ${I1}, 100, ${'a'.repeat(64)}, 'idem-2', ${PII}, ${NOW}, ${NOW})`.execute(old);

    await migrateToLatest(old);

    expect(await old.selectFrom('holds').select('guest_pii_ref').execute()).toEqual([{ guest_pii_ref: PII }]);
    expect(await old.selectFrom('contributions').select('guest_pii_ref').execute()).toEqual([{ guest_pii_ref: PII }]);
    await old.destroy();
  });
});

describe('0007 owner_pii', () => {
  const W2 = '22222222-2222-7222-8222-222222222222';
  const VENMO_ONLY = '44444444-4444-7444-8444-444444444444';
  const ZELLE_ONLY = '66666666-6666-7666-8666-666666666666';
  const W1_CREATED = '2025-06-01T12:00:00.000Z';
  /** A database at 0006 holding list W1 with both handles, W2 with neither and one list with each handle alone, migrated to the latest. */
  async function migratedFrom0006() {
    const old = createDb(':memory:');
    const upTo0006 = Object.fromEntries(Object.entries(migrations).filter(([name]) => name < '0007'));
    await runMigrations(old as unknown as Kysely<unknown>, upTo0006);
    // Raw SQL: the typed schema no longer has these columns.
    await sql`insert into wishlists (id, slug, title, owner_token, key, key_gen, created_at, venmo_handle, zelle_handle)
      values (${W1}, 's1', 't', 'o', 'k', 1, ${W1_CREATED}, 'my-venmo', 'me@example.com'), (${W2}, 's2', 't', 'o', 'k', 1, ${NOW}, null, null),
        (${VENMO_ONLY}, 's3', 't', 'o', 'k', 1, ${NOW}, 'only-venmo', null), (${ZELLE_ONLY}, 's4', 't', 'o', 'k', 1, ${NOW}, null, 'only@example.com')`.execute(old);
    await migrateToLatest(old);
    return old;
  }
  const handlesOf = (old: Kysely<Database>, id: string) => old.selectFrom('wishlists')
    .leftJoin('owner_pii as venmo', 'venmo.id', 'wishlists.venmo_owner_pii_ref')
    .leftJoin('owner_pii as zelle', 'zelle.id', 'wishlists.zelle_owner_pii_ref')
    .select(['venmo.handle as venmo', 'venmo.method as venmoMethod', 'zelle.handle as zelle', 'zelle.method as zelleMethod'])
    .where('wishlists.id', '=', id).executeTakeFirstOrThrow();

  it("moves each list's Venmo and Zelle handles into owner_pii rows the list references", async () => {
    const old = await migratedFrom0006();
    expect(await handlesOf(old, W1)).toEqual({ venmo: 'my-venmo', venmoMethod: 'venmo', zelle: 'me@example.com', zelleMethod: 'zelle' });
    await old.destroy();
  });

  it("stamps each copied handle with its list's creation time", async () => {
    const old = await migratedFrom0006();
    expect(await old.selectFrom('owner_pii').select('created_at').where('wishlist_id', '=', W1).execute())
      .toEqual([{ created_at: W1_CREATED }, { created_at: W1_CREATED }]);
    await old.destroy();
  });

  it('moves a Venmo handle alone into one row, leaving the list with no Zelle row', async () => {
    const old = await migratedFrom0006();
    expect(await handlesOf(old, VENMO_ONLY)).toEqual({ venmo: 'only-venmo', venmoMethod: 'venmo', zelle: null, zelleMethod: null });
    expect(await old.selectFrom('owner_pii').select('method').where('wishlist_id', '=', VENMO_ONLY).execute()).toEqual([{ method: 'venmo' }]);
    await old.destroy();
  });

  it('moves a Zelle handle alone into one row, leaving the list with no Venmo row', async () => {
    const old = await migratedFrom0006();
    expect(await handlesOf(old, ZELLE_ONLY)).toEqual({ venmo: null, venmoMethod: null, zelle: 'only@example.com', zelleMethod: 'zelle' });
    expect(await old.selectFrom('owner_pii').select('method').where('wishlist_id', '=', ZELLE_ONLY).execute()).toEqual([{ method: 'zelle' }]);
    await old.destroy();
  });

  it('gives a list with no handles no owner_pii rows', async () => {
    const old = await migratedFrom0006();
    expect(await handlesOf(old, W2)).toEqual({ venmo: null, venmoMethod: null, zelle: null, zelleMethod: null });
    expect(await old.selectFrom('owner_pii').select('id').where('wishlist_id', '=', W2).execute()).toEqual([]);
    await old.destroy();
  });

  it('drops the Venmo and Zelle handle columns from wishlists', async () => {
    const old = await migratedFrom0006();
    const columns = (await sql<{ name: string }>`select name from pragma_table_info('wishlists')`.execute(old)).rows.map((r) => r.name);
    expect(columns.filter((name) => name.endsWith('_handle'))).toEqual([]);
    await old.destroy();
  });
});

describe('the holds schema', () => {
  it("stores a hold's lifecycle timestamps, each null until set", async () => {
    await db.insertInto('holds').values(holdRow()).execute();

    const row = await db.selectFrom('holds').select(['extended_at', 'released_at', 'purchased_at', 'purchased_units']).executeTakeFirstOrThrow();

    expect(row).toEqual({ extended_at: null, released_at: null, purchased_at: null, purchased_units: null });
  });

  it('refuses a hold that is both released and purchased', async () => {
    await expect(db.insertInto('holds').values(holdRow({ released_at: NOW, purchased_at: NOW, purchased_units: 1 })).execute())
      .rejects.toThrow(/CHECK constraint failed/);
  });

  it.each([
    ['a hold of 0 units', { units: 0 }],
    ['purchased units above the units held', { units: 2, purchased_at: NOW, purchased_units: 3 }],
    ['a purchase of 0 units', { units: 2, purchased_at: NOW, purchased_units: 0 }],
    ['purchased units on a hold that is not purchased', { units: 2, purchased_units: 1 }],
    ['a purchase without purchased units', { purchased_at: NOW }],
    ['a buy undone on a hold that was never bought', { buy_undone_at: NOW }],
  ])('rejects %s', async (_case, overrides) => {
    await expect(db.insertInto('holds').values(holdRow(overrides)).execute()).rejects.toThrow(/CHECK constraint failed/);
  });

  it.each([
    ['of an unknown type', { type: 'bundle' }],
    ['that is a group gift without a price', { type: 'group', price_minor: null }],
    ['that is a group gift for more than one unit', { type: 'group', price_minor: 45000, quantity: 2 }],
  ])('refuses an item %s', async (_case, overrides) => {
    const row = { id: '44444444-4444-7444-8444-444444444444', wishlist_id: W1, title: 'Mixer', quantity: 1, position: 0, created_at: NOW, ...overrides };
    await expect(db.insertInto('items').values(row).execute()).rejects.toThrow(/CHECK constraint failed/);
  });

  it.each(['holds', 'contributions'])('gives %s no index beyond its constraints', async (table) => {
    const { rows } = await sql<{ name: string }>`select name from pragma_index_list(${table}) where name not like 'sqlite_autoindex%'`.execute(db);

    expect(rows).toEqual([]);
  });

  it.each(['holds', 'contributions'])('gives %s a unique index that starts with item_id, so it serves lookups by item', async (table) => {
    const { rows } = await sql<{ name: string }>`select ii.name from pragma_index_list(${table}) il, pragma_index_info(il.name) ii where il.origin = 'u' and ii.seqno = 0`.execute(db);

    expect(rows).toEqual([{ name: 'item_id' }]);
  });

  it('refuses an event row without an actor', async () => {
    await expect(sql`insert into event_log (item_id, seq, event_type, payload, recorded_at) values (${I1}, 1, 'ItemHeld', '{}', ${NOW})`.execute(db))
      .rejects.toThrow(/NOT NULL constraint failed: event_log.actor/);
  });

  it('refuses an actor other than guest or owner — there is no system role (ADR-0075)', async () => {
    await expect(sql`insert into event_log (item_id, seq, event_type, actor, payload, recorded_at) values (${I1}, 1, 'ItemHeld', 'system', '{}', ${NOW})`.execute(db))
      .rejects.toThrow(/CHECK constraint failed/);
  });

  it('accepts both roles', async () => {
    await sql`insert into event_log (item_id, seq, event_type, actor, payload, recorded_at) values (${I1}, 1, 'ItemHeld', 'guest', '{}', ${NOW})`.execute(db);
    await sql`insert into event_log (item_id, seq, event_type, actor, payload, recorded_at) values (${I1}, 2, 'HoldReleased', 'owner', '{}', ${NOW})`.execute(db);

    const { rows } = await sql<{ actor: string }>`select actor from event_log order by seq`.execute(db);
    expect(rows.map((r) => r.actor)).toEqual(['guest', 'owner']);
  });
});

describe('migrateToLatest on a database an older build created', () => {
  it('refuses to start, naming the table and how to recover', async () => {
    const stale = createDb(':memory:');
    // The skeleton's event_log, before ADR-0075 added `actor`.
    await sql`create table event_log (id integer primary key autoincrement, item_id text not null, seq integer not null,
      event_type text not null, payload text not null, recorded_at text not null)`.execute(stale);

    const migrating = migrateToLatest(stale);

    await expect(migrating).rejects.toThrow(StaleSchemaError);
    await expect(migrating).rejects.toThrow(/"event_log".*migration is missing/s);
    await expect(migrating).rejects.not.toThrow(/delete/i);
    await expect(migrating).rejects.toThrow(/deploy the release that last ran against this database/i);
    await stale.destroy();
  });

  it('adopts a database the first release created, keeping its rows as storybook lists and recording every migration', async () => {
    const released = createDb(':memory:');
    // The first release ran 0001_init's up on every start and recorded nothing.
    await up(released as unknown as Kysely<unknown>);
    await released.insertInto('wishlists').values({ id: W1, slug: 's', title: 't', owner_token: 'o', key: 'k', key_gen: 1, created_at: NOW }).execute();

    await migrateToLatest(released);

    expect(await released.selectFrom('wishlists').select(['id', 'slug', 'theme']).execute()).toEqual([{ id: W1, slug: 's', theme: 'storybook' }]);
    expect((await sql`select name from kysely_migration`.execute(released)).rows).toEqual([
      { name: '0001_init' }, { name: '0002_item_positions' }, { name: '0003_items_wishlist_index' }, { name: '0004_wishlist_theme' }, { name: '0005_hold_buy_undone' },
      { name: '0006_guest_pii_ref' }, { name: '0007_owner_pii' },
    ]);
    await released.destroy();
  });

  it('accepts a database this build already migrated, on the next start', async () => {
    await expect(migrateToLatest(db)).resolves.toBeUndefined();
  });
});
