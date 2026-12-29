/**
 * Drizzle wraps a failed single statement in an error whose message holds the SQL
 * and the values a person typed; the database's reason is only on its cause. A batch
 * passes the reason through unwrapped. Outer messages are left out because typed
 * values could match a constraint or trigger name.
 */
export function databaseErrorText(error: unknown): string {
  return error instanceof Error && error.cause !== undefined
    ? databaseErrorText(error.cause)
    : String(error);
}
