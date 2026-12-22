/**
 * The brain's SQLite, behind a tiny interface so the same code runs on a Durable
 * Object (ctx.storage.sql) and in Node tests (node:sqlite).
 */
export type SqlValue = string | number | null;
export type Row = Record<string, SqlValue>;

export interface Sql {
  all<T = Row>(query: string, ...params: SqlValue[]): T[];
  one<T = Row>(query: string, ...params: SqlValue[]): T | null;
  /** Runs a statement and returns the number of rows written. */
  run(query: string, ...params: SqlValue[]): number;
  /** Runs `fn` atomically. */
  transaction<T>(fn: () => T): T;
}

/** Adapter for a SQLite-backed Durable Object's `ctx.storage`. */
export function durableObjectSql(storage: DurableObjectStorage): Sql {
  const sql = storage.sql;
  return {
    all<T>(query: string, ...params: SqlValue[]): T[] {
      return sql.exec(query, ...params).toArray() as T[];
    },
    one<T>(query: string, ...params: SqlValue[]): T | null {
      const rows = sql.exec(query, ...params).toArray();
      return (rows[0] as T | undefined) ?? null;
    },
    run(query: string, ...params: SqlValue[]): number {
      return sql.exec(query, ...params).rowsWritten;
    },
    transaction<T>(fn: () => T): T {
      return storage.transactionSync(fn);
    },
  };
}
