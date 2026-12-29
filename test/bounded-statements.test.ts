import { expect, test } from "vitest";

import { boundedStatements } from "../src/server/database/bounded-statements";

// Intent: a large write is split without losing, repeating or reordering a row,
// and no statement passes D1's published limit of 100 bound parameters.
const d1Limit = 100;

test("splits every short list of rows into complete, in-order statements that fit", () => {
  const rowSizes = [1, 20, 33, 50, 95];
  let cases = 0;
  for (const fixed of [0, 5]) {
    for (let length = 0; length <= 6; length += 1) {
      for (let code = 0; code < rowSizes.length ** length; code += 1) {
        const rows = Array.from({ length }, (_, id) => ({
          id,
          size: rowSizes[Math.floor(code / rowSizes.length ** id) % 5] ?? 0,
        }));
        const statements = boundedStatements(rows, (group) => ({
          group,
          toSQL: () => ({
            params: Array.from({
              length: group.reduce((sum, row) => sum + row.size, fixed),
            }),
          }),
        }));
        if (
          statements.some(({ toSQL }) => toSQL().params.length > d1Limit) ||
          statements.flatMap(({ group }) => group).length !== length ||
          statements
            .flatMap(({ group }) => group)
            .some((row, index) => row !== rows[index])
        ) {
          expect.fail(
            `fixed ${fixed}, rows ${rows.map(({ size }) => size).join(",")}`,
          );
        }
        cases += 1;
      }
    }
  }
  expect(cases).toBe(39_062);
});
