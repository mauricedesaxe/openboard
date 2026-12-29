import { expect, test } from "vitest";

import {
  initialIdentityScope,
  nextIdentityScope,
  type SettledUser,
} from "../src/client/identity-scope";

// Intent: private browser state is never shared between two identities
// (QA group H01).

const ana = { id: "ana", email: "ana@example.com" };
const ben = { id: "ben", email: "ben@example.com" };
const LONGEST = 7;

type Visit = {
  scope: typeof initialIdentityScope;
  shown: SettledUser;
  owners: ReadonlyMap<number, string>;
};

/** Reads the session once more and checks what the rule says about it. */
function readSession(before: Visit, reading: SettledUser): Visit {
  const { owners, scope, shown } = before;
  const next = nextIdentityScope(scope, reading);
  const expected = reading === undefined ? shown : reading;
  expect(next.user).toEqual(expected);

  const personChanged = shown !== undefined && expected?.id !== shown?.id;
  expect(next.generation).toBe(scope.generation + Number(personChanged));
  if (expected === undefined) return { scope: next, shown: expected, owners };

  const owner = expected?.id ?? "";
  expect(owners.get(next.generation) ?? owner).toBe(owner);
  return {
    scope: next,
    shown: expected,
    owners: new Map(owners).set(next.generation, owner),
  };
}

// Rule: whatever order session readings arrive in, a generation of private
// state belongs to one identity, and an unread session changes nothing.
test(`gives each identity its own state in every order of up to ${LONGEST} session readings`, () => {
  const readings: SettledUser[] = [undefined, null, ana, ben];
  let orders = 0;
  const visit = (reached: Visit, depth: number) => {
    orders += 1;
    if (depth === LONGEST) return;
    for (const reading of readings) {
      visit(readSession(reached, reading), depth + 1);
    }
  };
  visit(
    { scope: initialIdentityScope, shown: undefined, owners: new Map() },
    0,
  );
  expect(orders).toBe((4 ** (LONGEST + 1) - 1) / 3);
});
