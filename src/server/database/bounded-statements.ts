/** D1 refuses a statement with more bound parameters than this. */
export const maxBoundParameters = 100;

type BoundStatement = { toSQL(): { params: unknown[] } };

/**
 * Splits rows into as few in-order statements as fit D1's parameter limit.
 *
 * Each row is measured from the statement it builds, because Drizzle also binds
 * column defaults that the row never mentions. Parameters outside the rows are
 * counted once per row, so a full statement can only be under the limit. The
 * caller must run every returned statement in one `batch` to keep the write
 * all-or-nothing.
 */
export function boundedStatements<Row, Statement extends BoundStatement>(
  rows: readonly Row[],
  build: (rows: Row[]) => Statement,
): Statement[] {
  const groups: Row[][] = [];
  let group: Row[] = [];
  let parameters = 0;
  for (const row of rows) {
    const rowParameters = build([row]).toSQL().params.length;
    if (group.length > 0 && parameters + rowParameters > maxBoundParameters) {
      groups.push(group);
      group = [];
      parameters = 0;
    }
    group.push(row);
    parameters += rowParameters;
  }
  if (group.length > 0) groups.push(group);
  return groups.map((values) => build(values));
}
