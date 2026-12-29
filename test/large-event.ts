import { expect } from "vitest";
import { z } from "zod";

import { callTrpc, getResult, testEnvironment, workerFetch } from "./support";

const idSchema = z.object({ id: z.string() });

export type LargeEvent = {
  slug: string;
  ownerCookie: string;
  cfpId: string;
  trackId: string;
  roomIds: string[];
};

export async function mutate(
  procedure: string,
  input: unknown,
  cookie: string,
): Promise<unknown> {
  const response = await callTrpc(procedure, input, cookie);
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return getResult(response.body, z.unknown());
}

export async function read<T>(
  procedure: string,
  input: unknown,
  schema: z.ZodType<T>,
  cookie?: string,
): Promise<T> {
  return getResult(
    (await callTrpc(procedure, input, cookie, "query")).body,
    schema,
  );
}

export async function createLargeEvent(
  ownerCookie: string,
  slug: string,
  customFields: unknown[] = [],
): Promise<LargeEvent> {
  await mutate(
    "events.create",
    {
      name: "Platform Week",
      slug,
      startsOn: "2028-08-14",
      endsOn: "2028-08-16",
      timezone: "Europe/Berlin",
    },
    ownerCookie,
  );
  const track = idSchema.parse(
    await mutate("tracks.create", { slug, name: "Platform" }, ownerCookie),
  );
  const roomIds: string[] = [];
  for (const name of ["Main hall", "Studio", "Library", "Terrace"]) {
    roomIds.push(
      idSchema.parse(await mutate("rooms.create", { slug, name }, ownerCookie))
        .id,
    );
  }
  const definition = {
    name: "Platform Week proposals",
    deadline: "2028-06-01T00:00:00Z",
    formats: ["Talk"],
    customFields,
  };
  const cfp = idSchema.parse(
    await mutate("cfps.createDraft", { slug, ...definition }, ownerCookie),
  );
  await mutate(
    "cfps.open",
    {
      slug,
      cfpId: cfp.id,
      expectedDeadline: definition.deadline,
      ...definition,
    },
    ownerCookie,
  );
  return { slug, ownerCookie, cfpId: cfp.id, trackId: track.id, roomIds };
}

export function speakers(prefix: string, size: number) {
  return Array.from({ length: size }, (_, index) => ({
    name: `Speaker ${prefix}-${index + 1}`,
    email: `speaker-${prefix}-${index + 1}@example.com`,
  }));
}

export function proposalInput(
  event: LargeEvent,
  number: number,
  proposedSpeakers = speakers(`${event.slug}-${number}`, 1),
) {
  const fileAnswers: Record<string, string> = {};
  return {
    slug: event.slug,
    cfpId: event.cfpId,
    clientDraftId: crypto.randomUUID(),
    title: `Session ${String(number).padStart(3, "0")}`,
    abstract: `What an event team learned from running session ${number}.`,
    format: "Talk",
    trackId: event.trackId,
    proposedSpeakers,
    customAnswers: {},
    fileAnswers,
  };
}

export async function submit(
  cookie: string,
  input: ReturnType<typeof proposalInput>,
): Promise<string> {
  return idSchema.parse(await mutate("submissions.submit", input, cookie)).id;
}

export async function uploadPdf(
  event: LargeEvent,
  cookie: string,
  clientDraftId: string,
  fieldKey: string,
): Promise<string> {
  return idSchema.parse(
    await mutate(
      "submissions.uploadFile",
      {
        slug: event.slug,
        cfpId: event.cfpId,
        clientDraftId,
        uploadId: crypto.randomUUID(),
        fieldKey,
        customAnswers: {},
        fileName: `${fieldKey}.pdf`,
        contentType: "application/pdf",
        contentBase64: btoa(`%PDF-1.7 ${fieldKey}`),
      },
      cookie,
    ),
  ).id;
}

export async function queueDecisions(
  event: LargeEvent,
  submissionIds: string[],
  statusOf: (index: number) => "accept_queued" | "decline_queued",
) {
  await mutate("reviews.openRound", { slug: event.slug }, event.ownerCookie);
  await mutate(
    "reviews.closeRound",
    { slug: event.slug, allowMissingReviews: true },
    event.ownerCookie,
  );
  const selections = [];
  for (const [index, submissionId] of submissionIds.entries()) {
    const status = statusOf(index);
    await mutate(
      "decisions.queue",
      {
        slug: event.slug,
        submissionId,
        status,
        expectedRevision: 0,
        expectedSubmissionRevision: 1,
      },
      event.ownerCookie,
    );
    selections.push({
      submissionId,
      expectedStatus: status,
      expectedRevision: 1,
      expectedSubmissionRevision: 1,
    });
  }
  return selections;
}

export async function inviteReviewer(
  event: LargeEvent,
  reviewerCookie: string,
  email: string,
): Promise<void> {
  await mutate(
    "eventTeam.invite",
    { slug: event.slug, email, role: "reviewer" },
    event.ownerCookie,
  );
  const response = await workerFetch(
    `/api/dev/invitation-secret?email=${encodeURIComponent(email)}`,
  );
  const { secret } = z
    .object({ secret: z.string() })
    .parse(await response.json());
  await mutate("invitations.accept", { secret }, reviewerCookie);
}

/** Every stored row outside sign-in bookkeeping, so a partial write shows. */
export async function storedRows(): Promise<Record<string, unknown[]>> {
  const { results: tables } = await testEnvironment.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT IN ('d1_migrations', 'session', 'verification')",
  ).all<{ name: string }>();
  const contents = await testEnvironment.DB.batch(
    tables.map(({ name }) =>
      testEnvironment.DB.prepare(`SELECT * FROM "${name}" ORDER BY 1`),
    ),
  );
  return Object.fromEntries(
    tables.map(({ name }, index) => [name, contents[index]?.results ?? []]),
  );
}

/** Expects an attempt that fails after `after` new rows to change nothing. */
export async function expectNothingStored(
  table: string,
  after: number,
  attempt: () => ReturnType<typeof callTrpc>,
): Promise<void> {
  const before = await storedRows();
  await withFailingInsert(table, after, async () => {
    expect((await attempt()).status, `${table} ${after}`).toBe(500);
  });
  expect(await storedRows(), `${table} ${after}`).toEqual(before);
}

/** Makes the database refuse the write that follows `after` new rows. */
async function withFailingInsert(
  table: string,
  after: number,
  operation: () => Promise<void>,
): Promise<void> {
  const existing = await count(`SELECT COUNT(*) AS count FROM ${table}`);
  await testEnvironment.DB.exec(
    `CREATE TRIGGER injected_failure BEFORE INSERT ON ${table} WHEN (SELECT COUNT(*) FROM ${table}) = ${existing + after} BEGIN SELECT RAISE(ABORT, 'injected failure'); END;`,
  );
  try {
    await operation();
  } finally {
    await testEnvironment.DB.exec("DROP TRIGGER injected_failure;");
  }
}

export async function count(
  query: string,
  ...values: unknown[]
): Promise<number> {
  const row = await testEnvironment.DB.prepare(query)
    .bind(...values)
    .first<{ count: number }>();
  return row?.count ?? 0;
}
