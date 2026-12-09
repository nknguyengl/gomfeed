import { sql, type SQL } from 'drizzle-orm';
import { PgDialect, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { containsInsensitive, escapeLike, orderOf, sliceOf } from '../../src/platform/paging.ts';

const rows = pgTable('rows', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  postedAt: timestamp('posted_at', { withTimezone: true }),
});
const dialect = new PgDialect();
const render = (parts: SQL[]) => dialect.sqlToQuery(sql.join(parts, sql`, `));
const columns = { createdAt: rows.createdAt, postedAt: sql`coalesce(${rows.postedAt}, ${rows.createdAt})` };

describe('list paging', () => {
  it('orders by the allowed column, then by id in the same direction', () => {
    expect(render(orderOf({ field: 'createdAt', dir: 'desc' }, columns, rows.id)).sql).toBe('"rows"."created_at" desc, "rows"."id" desc');
    expect(render(orderOf({ field: 'createdAt', dir: 'asc' }, columns, rows.id)).sql).toBe('"rows"."created_at" asc, "rows"."id" asc');
  });

  it('orders by an expression the same way', () => {
    expect(render(orderOf({ field: 'postedAt', dir: 'desc' }, columns, rows.id)).sql).toBe(
      'coalesce("rows"."posted_at", "rows"."created_at") desc, "rows"."id" desc',
    );
  });

  it('skips the rows of earlier pages', () => {
    const slice = (page: number, perPage: number) => sliceOf({ page, perPage, sort: { field: 'createdAt', dir: 'desc' } }, columns, rows.id);
    expect(slice(1, 50)).toMatchObject({ limit: 50, offset: 0 });
    expect(slice(3, 20)).toMatchObject({ limit: 20, offset: 40 });
  });

  it('takes backslash, percent and underscore literally in a contains filter', () => {
    expect(escapeLike('50%_off\\now')).toBe('50\\%\\_off\\\\now');
    const query = dialect.sqlToQuery(containsInsensitive(rows.name, '100%_a\\b'));
    expect(query.sql).toBe('"rows"."name" ilike $1');
    expect(query.params).toEqual(['%100\\%\\_a\\\\b%']);
  });

  it('sends the text as a parameter, never inline', () => {
    const query = dialect.sqlToQuery(containsInsensitive(rows.name, "'; drop table rows; --"));
    expect(query.sql).toBe('"rows"."name" ilike $1');
    expect(query.params).toEqual(["%'; drop table rows; --%"]);
  });
});
