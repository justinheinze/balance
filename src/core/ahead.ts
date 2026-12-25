// Asking the database several things in one trip.
//
// A connection opened with pipeline: true (src/lib/db.ts) sends a statement
// the moment it is asked, without waiting for the answer to the one before.
// Answers still come back in the order the statements went out. So reads that
// don't need each other's answers can share a trip instead of taking one each,
// and a trip, not the reading, is most of what a small query costs.
//
// A connection without it (DB_PIPELINE=off) gets the same answers, one
// statement per trip, as if each had been awaited in turn.

import type pg from "pg";

/** A statement and its values, ready to send. */
export interface Statement {
  text: string;
  values: unknown[];
}

/** True when this connection sends statements without waiting for each answer. */
export const sendsAhead = (db: pg.ClientBase): boolean => Boolean((db as { pipeline?: boolean }).pipeline);

/**
 * Runs statements that don't depend on each other's answers, in order. Fails
 * with the first failure, as awaiting each would, and only once every answer
 * is in, so nothing is still owed on the connection.
 */
export async function together(db: pg.ClientBase, statements: Statement[]): Promise<pg.QueryResult[]> {
  if (!sendsAhead(db)) {
    const out: pg.QueryResult[] = [];
    for (const s of statements) out.push(await db.query(s.text, s.values));
    return out;
  }
  const answers = await Promise.allSettled(statements.map((s) => db.query(s.text, s.values)));
  return answers.map((a) => {
    if (a.status === "rejected") throw a.reason;
    return a.value;
  });
}

type Answers<T extends readonly (() => Promise<unknown>)[]> = { -readonly [K in keyof T]: Awaited<ReturnType<T[K]>> };

/**
 * Runs reads that don't depend on each other on one connection, so their
 * statements share trips. Only for reads: what each sees must not hang on
 * what another does. The answers come back in the order asked.
 *
 * A failure is thrown only once every read has finished, so none is left
 * running on a connection that has been handed back; and it is the failure
 * that happened first, the cause, not one of those it brought down with it.
 */
export async function atOnce<const T extends readonly (() => Promise<unknown>)[]>(db: pg.ClientBase, reads: T): Promise<Answers<T>> {
  if (!sendsAhead(db)) {
    const out: unknown[] = [];
    for (const read of reads) out.push(await read());
    return out as Answers<T>;
  }
  let failed: { error: unknown } | undefined;
  const out = await Promise.all(reads.map((read) => read().catch((error: unknown) => {
    failed ??= { error };
    return undefined;
  })));
  if (failed) throw failed.error;
  return out as Answers<T>;
}
