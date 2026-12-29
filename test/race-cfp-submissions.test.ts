import { expect, test } from "vitest";
import { z } from "zod";

import { updateDraftCfp } from "../src/server/cfps/repository";
import { createDatabase } from "../src/server/database/client";
import { createEvent } from "../src/server/events/repository";
import { submitProposal } from "../src/server/submissions/repository";
import { cfpSchema } from "../src/shared/cfps";
import { eventSchema, type UserId } from "../src/shared/events";
import { submissionSchema } from "../src/shared/submissions";

import { callTrpc, getResult, signIn, testEnvironment } from "./support";

const deadline = "2028-07-01T09:00:00Z";
const originalFormats = ["Talk", "Workshop"];

test("accepts four simultaneous applicants before and after the structure lock", async () => {
  // Each accepted proposal gets its own entry, even when several arrive at once.
  const organizer = await signInAlone("race-organizer@example.com");
  const cfp = await openCfp(organizer.userId);
  const applicants = await Promise.all(
    Array.from({ length: 8 }, (_, index) =>
      signInAlone(`race-applicant-${index}@example.com`),
    ),
  );
  const inputs = applicants.map((_, index) =>
    proposalInput(cfp, `applicant-${index}@example.com`),
  );
  const submitTogether = (from: number, to: number) =>
    Promise.all(
      inputs
        .slice(from, to)
        .map((input, offset) =>
          callTrpc(
            "submissions.submit",
            input,
            applicants[from + offset]?.cookie,
          ),
        ),
    );

  const first = await submitTogether(0, 4);
  expect(first.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
  const lockedAt = (await storedCfp(cfp.id)).structureLockedAt;
  expect(lockedAt).not.toBeNull();

  const later = await submitTogether(4, 8);
  expect(later.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
  expect((await storedCfp(cfp.id)).structureLockedAt).toBe(lockedAt);

  const receiptIds = (responses: typeof first) =>
    responses.map(({ body }) => getResult(body, z.object({ id: z.string() })));
  expect(receiptIds(await submitTogether(0, 4))).toEqual(receiptIds(first));
  expect(await storedEntries(cfp.id)).toEqual(
    inputs.map(({ title }) => ({ title, answers: 1, confirmations: 1 })),
  );
});

test("refuses a proposal that arrives after the deadline passes mid-request", async () => {
  // The deadline must hold at the write, not only at the earlier read.
  const organizer = await signInAlone("race-deadline-organizer@example.com");
  const applicant = await signInAlone("race-deadline-applicant@example.com");
  const cfp = await openCfp(organizer.userId);
  const submission = startSubmission(cfp, applicant.userId);
  await submission.read();
  await testEnvironment.DB.prepare("UPDATE cfps SET deadline = ? WHERE id = ?")
    .bind("2020-01-01T00:00:00Z", cfp.id)
    .run();

  expect(await submission.write()).toEqual({
    ok: false,
    error: "deadline_passed",
  });
  expect(await storedEntries(cfp.id)).toEqual([]);
});

const edits = {
  structure: { formats: [...originalFormats, "Keynote"] },
  rename: {
    name: "Renamed while applicants submit",
    deadline: "2028-07-15T09:00:00Z",
  },
} as const;

test.each(["structure", "rename"] as const)(
  "keeps two applicants and a %s edit consistent in every order",
  { timeout: 30_000 },
  async (kind) => {
    // A rename or a later deadline refuses nobody; a changed structure and a
    // proposal to the earlier form never both succeed.
    const organizer = await signInAlone(`race-${kind}-organizer@example.com`);
    const first = await signInAlone(`race-${kind}-first@example.com`);
    const second = await signInAlone(`race-${kind}-second@example.com`);

    // The applicants are interchangeable, so mirrored orders are left out.
    const orders = everyOrder(["first", "second", "edit"]).filter(
      (order) => order.indexOf("first") < order.indexOf("second"),
    );
    expect(orders).toHaveLength(45);
    for (const order of orders) {
      const cfp = await openCfp(organizer.userId);
      const outcomes = await runInOrder(order, {
        first: startSubmission(cfp, first.userId),
        second: startSubmission(cfp, second.userId),
        edit: startEdit(cfp, organizer.userId, edits[kind]),
      });
      const editCameFirst = writeOrder(order)[0] === "edit";
      const editAccepted = kind !== "structure" || editCameFirst;
      const proposalsAccepted = kind !== "structure" || !editCameFirst;

      expect(outcomes, order.join(" ")).toEqual({
        first: proposalsAccepted ? "ok" : "cfp_changed",
        second: proposalsAccepted ? "ok" : "cfp_changed",
        edit: editAccepted ? "ok" : "structure_locked",
      });
      const stored = await storedCfp(cfp.id);
      expect(
        { ...stored, structureLockedAt: stored.structureLockedAt !== null },
        order.join(" "),
      ).toEqual({
        name: cfp.name,
        deadline,
        formats: originalFormats,
        ...(editAccepted ? edits[kind] : {}),
        structureLockedAt: proposalsAccepted,
      });
      expect(await storedEntries(cfp.id), order.join(" ")).toEqual(
        proposalsAccepted
          ? Array.from({ length: 2 }, () => ({
              title: "Keeping a harbor system calm",
              answers: 1,
              confirmations: 1,
            }))
          : [],
      );
    }
  },
);

test(
  "keeps the first of two organizer saves in every order with an applicant",
  { timeout: 30_000 },
  async () => {
    // A save never overwrites another save that it has not seen.
    const organizer = await signInAlone("race-two-organizers@example.com");
    const applicant = await signInAlone(
      "race-two-organizers-applicant@example.com",
    );

    for (const order of everyOrder(["formats", "rename", "applicant"])) {
      const cfp = await openCfp(organizer.userId);
      const outcomes = await runInOrder(order, {
        formats: startEdit(cfp, organizer.userId, edits.structure),
        rename: startEdit(cfp, organizer.userId, edits.rename),
        applicant: startSubmission(cfp, applicant.userId),
      });
      const formatsSaved = writeOrder(order)[0] === "formats";
      const renameSaved = !formatsSaved;

      expect(outcomes.formats === "ok", order.join(" ")).toBe(formatsSaved);
      expect(outcomes.rename, order.join(" ")).toBe(
        renameSaved ? "ok" : "cfp_changed",
      );
      expect(outcomes.applicant, order.join(" ")).toBe(
        formatsSaved ? "cfp_changed" : "ok",
      );
      expect(await storedCfp(cfp.id), order.join(" ")).toMatchObject({
        name: renameSaved ? edits.rename.name : cfp.name,
        formats: formatsSaved ? edits.structure.formats : originalFormats,
      });
    }
  },
);

/** One address each: sign-in codes are rate limited per address. */
let signIns = 0;
async function signInAlone(email: string) {
  signIns += 1;
  const { cookie, userId } = await signIn(email, `198.51.100.${signIns}`);
  return { cookie, userId: eventSchema.shape.ownerUserId.parse(userId) };
}

type OpenCfp = Awaited<ReturnType<typeof openCfp>>;

async function openCfp(ownerUserId: UserId) {
  const slug = `race-${crypto.randomUUID()}`;
  const event = await createEvent(
    createDatabase(testEnvironment.DB),
    ownerUserId,
    {
      name: "Harbor Systems Conference",
      slug,
      startsOn: "2028-08-10",
      endsOn: "2028-08-12",
      timezone: "Europe/Berlin",
    },
  );
  if (!event.ok) throw new Error("The event was not created.");
  const eventId = event.value.id;
  const cfp = {
    id: cfpSchema.shape.id.parse(crypto.randomUUID()),
    trackId: submissionSchema.shape.track.shape.id.parse(crypto.randomUUID()),
    slug,
    name: "Share your systems story",
    deadline,
    formats: originalFormats,
    customFields: [],
  };
  const now = Date.now();
  await testEnvironment.DB.batch([
    testEnvironment.DB.prepare(
      `INSERT INTO tracks (id, event_id, name, position, created_at, updated_at)
       VALUES (?, ?, 'Web systems', 0, ?, ?)`,
    ).bind(cfp.trackId, eventId, now, now),
    testEnvironment.DB.prepare(
      `INSERT INTO cfps
       (id, event_id, name, deadline, status, formats_json, custom_fields_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'open', ?, '[]', ?, ?)`,
    ).bind(
      cfp.id,
      eventId,
      cfp.name,
      deadline,
      JSON.stringify(cfp.formats),
      now,
      now,
    ),
  ]);
  return cfp;
}

function proposalInput(cfp: OpenCfp, speakerEmail: string) {
  return {
    slug: cfp.slug,
    cfpId: cfp.id,
    clientDraftId: crypto.randomUUID(),
    formRevision: 1,
    title: "Keeping a harbor system calm",
    abstract: "How a small team keeps a busy harbor system understandable.",
    format: "Talk",
    trackId: cfp.trackId,
    proposedSpeakers: [{ name: "Harbor Speaker", email: speakerEmail }],
    customAnswers: {},
    fileAnswers: {},
  };
}

function startSubmission(cfp: OpenCfp, userId: UserId) {
  const email = `${userId}@example.com`;
  return pauseBeforeWrite((database) =>
    submitProposal(
      database,
      testEnvironment.FILES,
      userId,
      email,
      proposalInput(cfp, email),
    ),
  );
}

function startEdit(
  cfp: OpenCfp,
  userId: UserId,
  change: { name?: string; deadline?: string; formats?: readonly string[] },
) {
  return pauseBeforeWrite((database) =>
    updateDraftCfp(database, userId, cfp.slug, cfp.id, {
      name: change.name ?? cfp.name,
      deadline: change.deadline ?? cfp.deadline,
      formats: [...(change.formats ?? cfp.formats)],
      customFields: cfp.customFields,
      expectedDeadline: cfp.deadline,
      expectedRevision: 1,
    }),
  );
}

type WriteOutcome = { ok: true } | { ok: false; error: string };

/** Splits a request at its one atomic batch, so a test can order the halves. */
function pauseBeforeWrite(
  request: (
    database: ReturnType<typeof createDatabase>,
  ) => Promise<WriteOutcome>,
) {
  const reached = signal();
  const released = signal();
  const binding = new Proxy(testEnvironment.DB, {
    get(target, property) {
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          reached.resolve();
          await released.promise;
          return target.batch(statements);
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== "function") return value;
      const bound: unknown = value.bind(target);
      return bound;
    },
  });
  let outcome: Promise<WriteOutcome> = Promise.reject(
    new Error("The request must read before it writes."),
  );
  outcome.catch(() => undefined);
  return {
    read: async () => {
      outcome = request(createDatabase(binding));
      await Promise.race([reached.promise, outcome]);
    },
    write: () => {
      released.resolve();
      return outcome;
    },
  };
}

function signal() {
  let resolve = () => {};
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

async function runInOrder<Name extends string>(
  order: Name[],
  requests: Record<Name, ReturnType<typeof pauseBeforeWrite>>,
) {
  const outcomes: Partial<Record<Name, string>> = {};
  const started = new Set<Name>();
  for (const name of order) {
    if (!started.has(name)) {
      started.add(name);
      await requests[name].read();
      continue;
    }
    const outcome = await requests[name].write();
    outcomes[name] = outcome.ok ? "ok" : outcome.error;
  }
  return outcomes;
}

/** Every order in which each name appears twice: once to read, once to write. */
function everyOrder<Name extends string>(names: Name[]): Name[][] {
  const extend = (order: Name[]): Name[][] =>
    order.length === names.length * 2
      ? [order]
      : names
          .filter((name) => order.filter((used) => used === name).length < 2)
          .flatMap((name) => extend([...order, name]));
  return extend([]);
}

/** Each name's second appearance is its write. */
function writeOrder<Name extends string>(order: Name[]): Name[] {
  return order.filter((name, index) => order.indexOf(name) !== index);
}

async function storedCfp(cfpId: string) {
  const row = await testEnvironment.DB.prepare(
    `SELECT name, deadline, formats_json AS formats,
            structure_locked_at AS structureLockedAt
     FROM cfps WHERE id = ?`,
  )
    .bind(cfpId)
    .first<{
      name: string;
      deadline: string;
      formats: string;
      structureLockedAt: number | null;
    }>();
  if (!row) throw new Error("The CFP is missing.");
  const formats: unknown = JSON.parse(row.formats);
  return { ...row, formats };
}

async function storedEntries(cfpId: string) {
  const { results } = await testEnvironment.DB.prepare(
    `SELECT submissions.title,
       (SELECT COUNT(*) FROM form_responses
        WHERE form_responses.submission_id = submissions.id) AS answers,
       (SELECT COUNT(*) FROM communications
        WHERE communications.submission_id = submissions.id
          AND communications.purpose = 'submission_confirmation') AS confirmations
     FROM submissions WHERE cfp_id = ?`,
  )
    .bind(cfpId)
    .all();
  return results;
}
