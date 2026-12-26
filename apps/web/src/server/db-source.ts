// Where the Prisma implementations get their client.
//
// Route handlers use `appDb`, which imports the singleton from db.ts lazily, so modules that
// only use the pure parts do not read the environment or open a database pool. Database
// integration tests pass `fixedDb(client)` with a client bound to TEST_DATABASE_URL instead.
//
// A rate-limited write runs its handler inside `runInTransaction(tx, fn)` (rate-limit.ts). While
// `fn` runs, every `DbSource` returns that transaction instead of its own client, and a nested
// `$transaction(...)` call runs on it directly. So the repositories' writes, the rate-limit hit
// and the advisory lock share one database transaction, and a rejected or failed request writes
// nothing (Req 31.4, 31.8).
import { AsyncLocalStorage } from "node:async_hooks";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";

export type DbSource = () => Promise<PrismaClient>;

const activeTransaction = new AsyncLocalStorage<PrismaClient>();

/**
 * A client view of `tx` for code written against `PrismaClient`: model delegates and raw queries
 * go to `tx`; `$transaction(fn)` calls `fn(tx)` and `$transaction([...])` awaits the queries in
 * order, both inside the outer transaction.
 */
function joinTransaction(tx: Prisma.TransactionClient): PrismaClient {
  const $transaction = async (arg: unknown): Promise<unknown> => {
    if (typeof arg === "function") return (arg as (t: Prisma.TransactionClient) => unknown)(tx);
    if (Array.isArray(arg)) {
      const results: unknown[] = [];
      for (const query of arg as Promise<unknown>[]) results.push(await query);
      return results;
    }
    throw new TypeError("$transaction expects a function or an array of queries");
  };
  return new Proxy(tx, {
    get(target, key, receiver) {
      if (key === "$transaction") return $transaction;
      return Reflect.get(target, key, receiver) as unknown;
    },
  }) as unknown as PrismaClient;
}

/** Runs `fn` with every `DbSource` resolving to `tx` (see the file comment). */
export function runInTransaction<T>(
  tx: Prisma.TransactionClient,
  fn: () => Promise<T>,
): Promise<T> {
  return activeTransaction.run(joinTransaction(tx), fn);
}

/** True while code runs inside `runInTransaction`. */
export function inTransactionScope(): boolean {
  return activeTransaction.getStore() !== undefined;
}

/** The application singleton on DATABASE_URL. */
export const appDb: DbSource = async () =>
  activeTransaction.getStore() ?? (await import("./db")).prisma;

/** Always the given client. */
export function fixedDb(client: PrismaClient): DbSource {
  return async () => activeTransaction.getStore() ?? client;
}
