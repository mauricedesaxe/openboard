import { expect } from "vitest";

import { createDatabase } from "../src/server/database/client";
import { queueDecision } from "../src/server/reviews/repository";
import { updateOwnSubmission } from "../src/server/submissions/repository";
import {
  proposalUpdateSchema,
  type SubmissionId,
} from "../src/shared/submissions";

import type { ReviewEvent } from "./review-support";
import { testEnvironment } from "./support";

export const database = createDatabase(testEnvironment.DB);

export function ordersUpTo<T>(length: number, choices: readonly T[]): T[][] {
  const orders: T[][] = [[]];
  let latest: T[][] = [[]];
  for (let step = 0; step < length; step += 1) {
    latest = latest.flatMap((order) =>
      choices.map((choice) => [...order, choice]),
    );
    orders.push(...latest);
  }
  return orders;
}

export type InterleavedChange = {
  name: string;
  run: () => Promise<void>;
};

export async function runInOrder(order: InterleavedChange[]) {
  for (const { run } of order) await run();
}

export function describeOrder(order: InterleavedChange[]) {
  return order.map(({ name }) => name).join(", ");
}

// Runs `interleave` after the repository has read everything and just before its write.
export function databaseRacedBy(interleave: () => Promise<void>) {
  return createDatabase(
    new Proxy(testEnvironment.DB, {
      get(target, property) {
        if (property === "batch") {
          return async (statements: D1PreparedStatement[]) => {
            await interleave();
            return target.batch(statements);
          };
        }
        if (property === "prepare") {
          return (query: string) => {
            const statement = target.prepare(query);
            return query.trimStart().startsWith("INSERT INTO reviewer_assign")
              ? racedStatement(statement, interleave)
              : statement;
          };
        }
        const value: unknown = Reflect.get(target, property, target);
        if (typeof value !== "function") return value;
        const bound: unknown = value.bind(target);
        return bound;
      },
    }),
  );
}

// Drizzle runs a single write as `prepare(query).bind(...values).run()`.
function racedStatement(
  statement: D1PreparedStatement,
  interleave: () => Promise<void>,
) {
  return {
    bind: (...values: unknown[]) => ({
      run: async () => {
        await interleave();
        return statement.bind(...values).run();
      },
    }),
  };
}

export async function versions(submissionId: SubmissionId) {
  const row = await testEnvironment.DB.prepare(
    `SELECT submissions.revision AS submissionRevision, decisions.revision, decisions.status
     FROM submissions INNER JOIN decisions ON decisions.submission_id = submissions.id
     WHERE submissions.id = ?`,
  )
    .bind(submissionId)
    .first<{ submissionRevision: number; revision: number; status: string }>();
  if (!row) throw new Error("Expected the proposal");
  return row;
}

export async function queue(
  event: ReviewEvent,
  submissionId: SubmissionId,
  status: "pending" | "accept_queued" | "decline_queued",
) {
  const current = await versions(submissionId);
  expect(
    await queueDecision(database, event.owner.userId, {
      slug: event.slug,
      submissionId,
      status,
      expectedRevision: current.revision,
      expectedSubmissionRevision: current.submissionRevision,
    }),
  ).toMatchObject({ ok: true });
}

export async function edit(event: ReviewEvent, submissionId: SubmissionId) {
  const { submissionRevision } = await versions(submissionId);
  expect(
    await updateOwnSubmission(
      database,
      testEnvironment.FILES,
      event.submitter.userId,
      submissionId,
      proposalUpdateSchema.parse({
        expectedRevision: submissionRevision,
        title: `Edited after version ${submissionRevision}`,
        abstract: "The text the reviewer has not read yet.",
        format: "Talk",
        trackId: event.trackId,
        customAnswers: {},
      }),
    ),
  ).toMatchObject({ ok: true });
}

export async function closeRound(event: ReviewEvent) {
  await testEnvironment.DB.prepare(
    "UPDATE review_rounds SET status = 'closed' WHERE event_id = (SELECT id FROM events WHERE slug = ?)",
  )
    .bind(event.slug)
    .run();
}
