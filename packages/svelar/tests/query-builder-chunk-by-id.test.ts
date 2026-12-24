import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Connection } from '../src/database/Connection.js';
import { Schema } from '../src/database/SchemaBuilder.js';
import { Model } from '../src/orm/Model.js';
import { QueryBuilder } from '../src/orm/QueryBuilder.js';

describe('chunkById cursor safety', () => {
  class Item extends Model {
    static table = 'chunk_items';
    static primaryKey = 'slug';
    static incrementing = false;
  }

  beforeEach(async () => {
    await Connection.disconnect();
    Connection.configure({ default: 'test', connections: { test: { driver: 'sqlite', filename: ':memory:' } } });
    await new Schema().createTable(Item.table, (table) => {
      table.increments();
      table.string('slug').unique();
      table.integer('rank').nullable();
    });
    await new QueryBuilder(Item.table).insertMany(
      ['2', '10', 'a', 'b', '\ue000', '\u{10000}'].map((slug, i) => ({ slug, rank: i || null })),
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await Connection.disconnect();
  });

  it.each([2, 10])('rejects a missing projected key before delivery (size %i)', async (size) => {
    const callback = vi.fn(async () => false);
    await expect(new QueryBuilder(Item.table).select('slug').chunkById(size, callback)).rejects.toThrow(/chunkById.*id/);
    await expect(Item.query().select('id').chunkById(size, callback)).rejects.toThrow(/chunkById.*slug/);
    await expect(Item.lean().select('id').chunkById(size, callback)).rejects.toThrow(/chunkById.*slug/);
    expect(callback).not.toHaveBeenCalled();
  });

  it('rejects a null key even before the end of a page', async () => {
    const callback = vi.fn(async () => false);
    await expect(new QueryBuilder(Item.table).chunkById(2, callback, 'rank')).rejects.toThrow(/chunkById.*rank/);
    expect(callback).not.toHaveBeenCalled();
  });

  it('applies the offset only once and isolates the caller and unrelated sorts', async () => {
    const query = new QueryBuilder(Item.table).orderBy('slug', 'desc').orderByRaw('id + ?', [10]).offset(1);
    const original = query.toSQL();
    const pages: number[][] = [];
    await query.chunkById(2, async (rows, lastId) => {
      pages.push(rows.map((row) => row.id));
      expect(lastId).toBe(rows.at(-1).id);
      if (pages.length > 3) return false;
    });
    expect(pages).toEqual([[2, 3], [4, 5], [6]]);
    expect(query.toSQL()).toEqual(original);
  });

  it('uses a descending qualified key with grouped filters, a single offset and early exit', async () => {
    const query = new QueryBuilder(Item.table).select('chunk_items.id')
      .where('id', '>=', 4).orWhere('id', '<=', 2).orderBy('chunk_items.id', 'desc').skip(1);
    const ids: number[] = [];
    await query.chunkById(1, async (rows) => {
      ids.push(rows[0].id);
      return ids.length < 3;
    }, 'chunk_items.id');
    expect(ids).toEqual([5, 4, 2]);
  });

  it('uses database order for text, including numeric-looking keys and non-UTF-16 collation', async () => {
    const slugs: string[] = [];
    await Item.query().orderBy('slug', 'desc').offset(0).chunkById(1, async (_rows, lastId) => {
      slugs.push(lastId);
      if (slugs.length > 6) return false;
    });
    expect(slugs).toEqual(['\u{10000}', '\ue000', 'b', 'a', '2', '10']);
  });

  it('seeks with original model values while preserving cast callback keys', async () => {
    class NumericItem extends Model {
      static table = Item.table;
      static primaryKey = 'slug';
      static casts = { slug: 'number' as const };
    }
    await new QueryBuilder(Item.table).insert({ slug: '03' });
    const slugs: number[] = [];
    await NumericItem.where('slug', '03').orWhere('slug', '10').chunkById(1, async (_rows, lastId) => {
      slugs.push(lastId);
      if (slugs.length > 2) return false;
    });
    expect(slugs).toEqual([3, 10]);
  });

  it('does not compare numeric driver strings lexicographically or coerce them to numbers', async () => {
    const ids = ['9', '10', '9007199254740992', '9007199254740993'];
    const raw = vi.spyOn(Connection, 'raw').mockResolvedValue([]);
    for (const id of ids) raw.mockResolvedValueOnce([{ id }]);
    const seen: string[] = [];
    await new QueryBuilder(Item.table).chunkById(1, async (_rows, id) => { seen.push(id); });
    expect(seen).toEqual(ids);
    expect(raw.mock.calls.slice(1).map((call) => call[1])).toEqual(ids.map((id) => [id]));
  });

  it('snapshots a mutable key before handing it to the callback', async () => {
    const raw = vi.spyOn(Connection, 'raw').mockResolvedValueOnce([{ id: new Date(100) }]).mockResolvedValue([]);
    await new QueryBuilder(Item.table).chunkById(1, async (_rows, id) => { id.setTime(200); });
    expect(raw.mock.calls[1][1]).toEqual([new Date(100)]);
  });

  it('rejects an invalid cursor direction before execution', async () => {
    const raw = vi.spyOn(Connection, 'raw');
    const query = new QueryBuilder(Item.table).orderBy('id', 'invalid' as 'asc');
    await expect(query.chunkById(1, async () => false)).rejects.toThrow(/direction/);
    expect(raw).not.toHaveBeenCalled();
  });

  it.each([
    { direction: 'asc', first: [1, 2], next: [2] },
    { direction: 'asc', first: [1, 3], next: [2, 4] },
    { direction: 'desc', first: [4, 3], next: [4] },
    { direction: 'asc', first: [0n, 9007199254740994n], next: [9007199254740993n] },
    { direction: 'desc', first: ['z', 'a'], next: ['z', 'a'] },
    { direction: 'asc', first: [Buffer.from([1]), Buffer.from([2])], next: [Buffer.from([2])] },
  ] as const)('rejects non-progressing $direction pages before the callback', async ({ direction, first, next }) => {
    const raw = vi.spyOn(Connection, 'raw').mockResolvedValueOnce(first.map((id) => ({ id })))
      .mockResolvedValueOnce(next.map((id) => ({ id }))).mockResolvedValue([]);
    const callback = vi.fn(async () => {});
    await expect(new QueryBuilder(Item.table).orderBy('id', direction).chunkById(2, callback))
      .rejects.toThrow(/chunkById.*id.*advance/);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(raw).toHaveBeenCalledTimes(2);
  });
});
