import { expect, test } from "vitest";
import { z } from "zod";

import {
  moveAgendaItem,
  placeProgramItem,
  placeServiceBlock,
  updateServiceBlock,
} from "../src/server/agendas/repository";
import { createDraftCfp, saveAndOpenCfp } from "../src/server/cfps/repository";
import { createDatabase } from "../src/server/database/client";
import {
  attachTaskFile,
  confirmManualTask,
  createTaskAssignment,
  createTaskDefinition,
  overrideTask,
  rejectTaskEvidence,
  waiveTask,
} from "../src/server/onboarding/repository";
import {
  createRoom,
  createTrack,
  updateRoom,
  updateTrack,
} from "../src/server/program-setup/repository";
import { programItemIdSchema } from "../src/shared/agendas";
import { cfpFormContractSchema } from "../src/shared/cfps";
import { eventSchema, roomIdSchema } from "../src/shared/events";

import { databaseWithCompetingEdit } from "./competing-edit";
import {
  createLargeEvent,
  mutate,
  proposalInput,
  queueDecisions,
  submit,
} from "./large-event";
import { callTrpc, eventId, signIn, testEnvironment } from "./support";

// Intent for this file: a refused save tells the person the database's true
// reason.

const database = createDatabase(testEnvironment.DB);
const userIdSchema = eventSchema.shape.ownerUserId;
const trackIdSchema = cfpFormContractSchema.shape.tracks.element.shape.id;
const morning = {
  startsAtLocal: "2028-08-14T09:00",
  endsAtLocal: "2028-08-14T10:00",
};

test("names the evidence that already settled a task", async () => {
  const { slug, ownerId, ownerCookie, speakerId, itemId } =
    await createProgram("refused-evidence");
  const manual = () => assignTask(ownerId, slug, itemId, "manual");

  const rejected = await manual();
  const { evidenceId } = value(
    await confirmManualTask(database, speakerId, rejected),
  );
  const reject = () =>
    callTrpc(
      "onboarding.rejectEvidence",
      { evidenceId, reason: "Signed the wrong form" },
      ownerCookie,
    );
  expect((await reject()).status).toBe(200);
  expect(await reject()).toMatchObject({
    status: 409,
    body: { error: { message: "This evidence was already rejected." } },
  });

  const [confirmed, waived, overridden] = [
    await manual(),
    await manual(),
    await manual(),
  ];
  expect({
    reject: await rejectTaskEvidence(database, ownerId, evidenceId, "Again"),
    confirm: await confirmManualTask(
      databaseWithCompetingEdit(() =>
        waiveTask(database, ownerId, confirmed, "Signed on paper"),
      ),
      speakerId,
      confirmed,
    ),
    waive: await waiveTask(
      databaseWithCompetingEdit(() =>
        confirmManualTask(database, speakerId, waived),
      ),
      ownerId,
      waived,
      "Signed on paper",
    ),
    override: await overrideTask(
      databaseWithCompetingEdit(() =>
        confirmManualTask(database, speakerId, overridden),
      ),
      ownerId,
      overridden,
      "Signed on paper",
    ),
  }).toEqual({
    reject: refused("already_rejected"),
    confirm: refused("current_evidence_exists"),
    waive: refused("current_evidence_exists"),
    override: refused("current_evidence_exists"),
  });
});

test("keeps a file replacement race apart from an unrelated constraint", async () => {
  const { slug, ownerId, speakerId, itemId } =
    await createProgram("refused-files");
  const slides = await assignTask(ownerId, slug, itemId, "file");
  const upload = (files: R2Bucket, fileName: string) =>
    attachTaskFile(database, files, speakerId, {
      assignmentId: slides,
      fileName,
      contentType: "application/pdf",
      contentBase64: btoa(`%PDF-1.7 ${fileName}`),
    });
  value(await upload(testEnvironment.FILES, "slides-v1.pdf"));
  expect(
    await upload(
      filesWithCompetingUpload(() =>
        upload(testEnvironment.FILES, "slides-v2.pdf"),
      ),
      "slides-v3.pdf",
    ),
  ).toEqual(refused("current_evidence_exists"));

  // The table's CHECK refuses a blank reason, which is no existing evidence.
  const agreement = await assignTask(ownerId, slug, itemId, "manual");
  expect(await waiveTask(database, ownerId, agreement, " ")).toEqual(
    refused("persistence_failed"),
  );
});

test("names a track or room name taken during the save", async () => {
  const owner = await signIn("refused-names-owner@example.com");
  const ownerId = userIdSchema.parse(owner.userId);
  const slug = await createDraftEvent(owner.cookie, "refused-names");
  const setup = [ownerId, slug] as const;
  const track = value(await createTrack(database, ...setup, "Research"));
  const room = value(await createRoom(database, ...setup, "Attic"));

  expect({
    createTrack: await createTrack(
      databaseWithCompetingEdit(() => createTrack(database, ...setup, "Data")),
      ...setup,
      "Data",
    ),
    renameTrack: await updateTrack(
      databaseWithCompetingEdit(() =>
        createTrack(database, ...setup, "Security"),
      ),
      ...setup,
      trackIdSchema.parse(track.id),
      "Security",
    ),
    createRoom: await createRoom(
      databaseWithCompetingEdit(() => createRoom(database, ...setup, "Loft")),
      ...setup,
      "Loft",
    ),
    renameRoom: await updateRoom(
      databaseWithCompetingEdit(() =>
        createRoom(database, ...setup, "Workshop"),
      ),
      ...setup,
      roomIdSchema.parse(room.id),
      "Workshop",
    ),
  }).toEqual({
    createTrack: refused("duplicate_name"),
    renameTrack: refused("duplicate_name"),
    createRoom: refused("duplicate_name"),
    renameRoom: refused("duplicate_name"),
  });
});

test("does not read a typed name as the database's reason", async () => {
  const owner = await signIn("refused-unique-owner@example.com");
  const ownerId = userIdSchema.parse(owner.userId);
  const slug = await createDraftEvent(owner.cookie, "refused-unique");
  try {
    expect(
      await createTrack(
        databaseWithCompetingEdit(() =>
          testEnvironment.DB.exec(
            "ALTER TABLE tracks RENAME TO tracks_missing;",
          ),
        ),
        ownerId,
        slug,
        "Unique voices",
      ),
    ).toEqual(refused("persistence_failed"));
  } finally {
    await testEnvironment.DB.exec(
      "ALTER TABLE tracks_missing RENAME TO tracks;",
    );
  }
});

test("names why the agenda refused an item", async () => {
  const { slug, ownerId, ownerCookie, itemId, roomId } =
    await createProgram("refused-agenda");
  const { roomIds } = await createLargeEvent(ownerCookie, "refused-foreign");
  const foreignRoomId = roomIdSchema.parse(roomIds[0]);
  const talk = { slug, programItemId: itemId, roomId, ...morning };
  const lunch = {
    slug,
    title: "Lunch",
    scope: { type: "room" as const, roomId },
    ...morning,
  };
  const foreignLunch = {
    ...lunch,
    scope: { type: "room" as const, roomId: foreignRoomId },
  };
  const placeTalk = await placeProgramItem(
    databaseWithCompetingEdit(() => placeProgramItem(database, ownerId, talk)),
    ownerId,
    talk,
  );
  const block = value(await placeServiceBlock(database, ownerId, lunch));

  expect({
    placeTalk,
    placeBlock: await placeServiceBlock(database, ownerId, foreignLunch),
    moveItem: await moveAgendaItem(database, ownerId, {
      slug,
      agendaItemId: block.id,
      expectedRevision: 1,
      roomId: foreignRoomId,
      ...morning,
    }),
    updateBlock: await updateServiceBlock(database, ownerId, {
      ...foreignLunch,
      agendaItemId: block.id,
      expectedRevision: 1,
    }),
  }).toEqual({
    placeTalk: refused("program_item_unavailable"),
    placeBlock: refused("invalid_agenda_item"),
    moveItem: refused("invalid_agenda_item"),
    updateBlock: refused("invalid_agenda_item"),
  });
});

test("names the call for proposals that opened first", async () => {
  const owner = await signIn("refused-cfp-owner@example.com");
  const ownerId = userIdSchema.parse(owner.userId);
  const slug = await createDraftEvent(owner.cookie, "refused-cfp");
  value(await createTrack(database, ownerId, slug, "Platform"));
  const definition = {
    name: "Autumn proposals",
    deadline: "2028-06-01T00:00:00Z",
    formats: ["Talk"],
    customFields: [],
  };
  const draft = value(
    await createDraftCfp(database, ownerId, slug, definition),
  );
  const event = await eventId(slug);
  // The app allows one draft and opens only drafts, so a second open call can
  // only be written directly.
  const openAnother = () =>
    testEnvironment.DB.prepare(
      "INSERT INTO cfps (id, event_id, name, deadline, status, formats_json, custom_fields_json, created_at, updated_at) VALUES (?, ?, 'Spring proposals', ?, 'open', '[]', '[]', 1, 1)",
    )
      .bind(crypto.randomUUID(), event, definition.deadline)
      .run();

  expect(
    await saveAndOpenCfp(
      databaseWithCompetingEdit(openAnother),
      ownerId,
      slug,
      draft.id,
      { ...definition, expectedDeadline: definition.deadline },
    ),
  ).toEqual(refused("already_open"));
});

function refused(error: string) {
  return { ok: false, error };
}

function value<T>(
  result: { ok: true; value: T } | { ok: false; error: string },
): T {
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

/** Runs a colleague's upload after the current file was read and before the write. */
function filesWithCompetingUpload(upload: () => Promise<unknown>): R2Bucket {
  const { FILES } = testEnvironment;
  // attachTaskFile calls only put before its write, and delete when it is refused.
  return {
    put: async (key: string, bytes: Uint8Array, options: R2PutOptions) => {
      await upload();
      return FILES.put(key, bytes, options);
    },
    delete: (key: string) => FILES.delete(key),
  } as unknown as R2Bucket;
}

async function createDraftEvent(cookie: string, slug: string) {
  await mutate(
    "events.create",
    {
      name: "Platform Week",
      slug,
      startsOn: "2028-08-14",
      endsOn: "2028-08-16",
      timezone: "Europe/Berlin",
    },
    cookie,
  );
  return slug;
}

async function createProgram(slug: string) {
  const owner = await signIn(`${slug}-owner@example.com`);
  const speakerEmail = `${slug}-speaker@example.com`;
  const speaker = await signIn(speakerEmail);
  const event = await createLargeEvent(owner.cookie, slug);
  const submissionId = await submit(
    speaker.cookie,
    proposalInput(event, 1, [{ name: "Maya Speaker", email: speakerEmail }]),
  );
  const selections = await queueDecisions(
    event,
    [submissionId],
    () => "accept_queued",
  );
  await mutate("decisions.publish", { slug, selections }, owner.cookie);
  const item = await testEnvironment.DB.prepare(
    "SELECT id FROM program_items WHERE submission_id = ?",
  )
    .bind(submissionId)
    .first();
  return {
    slug,
    ownerCookie: owner.cookie,
    ownerId: userIdSchema.parse(owner.userId),
    speakerId: userIdSchema.parse(speaker.userId),
    itemId: z.object({ id: programItemIdSchema }).parse(item).id,
    roomId: roomIdSchema.parse(event.roomIds[0]),
  };
}

async function assignTask(
  ownerId: z.infer<typeof userIdSchema>,
  slug: string,
  programItemId: z.infer<typeof programItemIdSchema>,
  completionMechanism: "file" | "manual",
) {
  const definition = value(
    await createTaskDefinition(database, ownerId, {
      slug,
      name: "Speaker agreement",
      scope: "program_item",
      completionMechanism,
      profileRequirement: null,
      formFields: null,
    }),
  );
  return value(
    await createTaskAssignment(database, ownerId, {
      slug,
      taskDefinitionId: definition.id,
      target: { scope: "program_item", programItemId },
      required: true,
      dueAt: null,
    }),
  ).id;
}
