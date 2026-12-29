import { createDatabase, type Database } from "../src/server/database/client";

import { testEnvironment } from "./support";

/** Runs another person's edit after the code has read and before it writes. */
export function databaseWithCompetingEdit(
  edit: () => Promise<unknown>,
): Database {
  const { DB } = testEnvironment;
  let pending = true;
  const competeOnce = async () => {
    if (!pending) return;
    pending = false;
    await edit();
  };
  const originals = new WeakMap<object, D1PreparedStatement>();
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
    // drizzle calls only bind and run on the statement of a write.
    const wrapped = {
      bind: (...values: unknown[]) => wrap(statement.bind(...values)),
      run: async () => {
        await competeOnce();
        return statement.run();
      },
    } as unknown as D1PreparedStatement;
    originals.set(wrapped, statement);
    return wrapped;
  };
  // drizzle calls only prepare and batch on the binding.
  return createDatabase({
    prepare: (query: string) =>
      /^\s*(insert|update)/i.test(query)
        ? wrap(DB.prepare(query))
        : DB.prepare(query),
    batch: async (statements: D1PreparedStatement[]) => {
      await competeOnce();
      return DB.batch(
        statements.map((statement) => originals.get(statement) ?? statement),
      );
    },
  } as unknown as D1Database);
}
