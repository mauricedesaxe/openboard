import { expect, test } from "vitest";
import { z } from "zod";

import { cfpSchema } from "../src/shared/cfps";
import { SUPPORTED_FILE_TYPES } from "../src/shared/files";

import { callTrpc, getResult, signIn, testEnvironment } from "./support";

const POWERPOINT =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const idSchema = z.object({ id: z.string() });

const slides = {
  key: "slides",
  label: "Slides",
  type: "file",
  required: true,
  acceptedTypes: ["application/pdf"],
  maxSizeMb: 1,
};

/** The first bytes real files of each type carry. */
const fileStarts: Record<(typeof SUPPORTED_FILE_TYPES)[number], number[]> = {
  "application/pdf": [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37],
  "image/jpeg": [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46],
  "image/png": [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  "image/gif": [0x47, 0x49, 0x46, 0x38, 0x39, 0x61],
  "image/webp": [0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x45, 0x42, 0x50],
};

// Repair asked for issue report H05: "Use one shared validated list of
// supported proposal file types in the builder and storage path."
test("a form takes exactly the file types an upload can store", async () => {
  const { slug, cfpId, owner } = await openCall("file-types", [
    { ...slides, acceptedTypes: [...SUPPORTED_FILE_TYPES] },
  ]);
  for (const contentType of SUPPORTED_FILE_TYPES) {
    const uploaded = await callTrpc(
      "submissions.uploadFile",
      uploadInput({ slug, cfpId, contentType, start: fileStarts[contentType] }),
      owner.cookie,
    );
    expect(uploaded.status, contentType).toBe(200);
  }

  for (const [slugSuffix, acceptedTypes] of Object.entries({
    powerpoint: [POWERPOINT],
    wildcard: ["image/*"],
    mixed: ["application/pdf", POWERPOINT],
  })) {
    const refused = await createCall(`refused-${slugSuffix}`, [
      { ...slides, acceptedTypes },
    ]);
    expect(refused.created.status, slugSuffix).toBe(400);
  }
});

// Repair asked for issue report H05: "Give existing impossible required forms a
// safe correction without silently dropping a requirement."
test("a sealed form nobody can complete can be corrected, and only that", async () => {
  const { slug, cfpId, owner, trackId } = await openCall("impossible", [
    { ...slides, required: false },
  ]);
  const proposal = {
    slug,
    cfpId,
    clientDraftId: crypto.randomUUID(),
    title: "Moving a busy service between databases",
    abstract: "What we learned moving a busy service between two databases.",
    format: "Talk",
    trackId,
    proposedSpeakers: [{ name: "Ines Okafor", email: "ines@example.com" }],
    customAnswers: {},
    fileAnswers: {},
  };
  expect(
    (await callTrpc("submissions.submit", proposal, owner.cookie)).status,
  ).toBe(200);
  // Forms saved before types were limited can hold ones nothing can store.
  const impossible = { ...slides, acceptedTypes: [POWERPOINT] };
  await testEnvironment.DB.prepare(
    "UPDATE cfps SET custom_fields_json = ? WHERE id = ?",
  )
    .bind(JSON.stringify([impossible]), cfpId)
    .run();

  const setup = getResult(
    (await callTrpc("cfps.getSetup", { slug }, owner.cookie, "query")).body,
    z.object({ open: cfpSchema }),
  ).open;
  expect(setup.structureLocked).toBe(true);
  expect(setup.customFields).toEqual([impossible]);

  const save = (customFields: unknown[], formats = setup.formats) =>
    callTrpc(
      "cfps.updateDraft",
      {
        slug,
        cfpId,
        expectedDeadline: setup.deadline,
        name: setup.name,
        deadline: setup.deadline,
        formats,
        customFields,
      },
      owner.cookie,
    );
  const corrected = { ...slides, acceptedTypes: ["application/pdf"] };
  expect((await save([])).status).toBe(409);
  expect((await save([{ ...corrected, required: false }])).status).toBe(409);
  expect((await save([corrected], ["Talk", "Panel"])).status).toBe(409);
  expect((await save([corrected])).status).toBe(200);
  expect(
    (
      await save([
        { ...corrected, acceptedTypes: ["application/pdf", "image/png"] },
      ])
    ).status,
  ).toBe(409);

  const next = { ...proposal, clientDraftId: crypto.randomUUID() };
  expect(
    (await callTrpc("submissions.submit", next, owner.cookie)).status,
  ).toBe(400);
  const uploaded = getResult(
    (
      await callTrpc(
        "submissions.uploadFile",
        uploadInput({
          slug,
          cfpId,
          clientDraftId: next.clientDraftId,
          contentType: "application/pdf",
          start: fileStarts["application/pdf"],
        }),
        owner.cookie,
      )
    ).body,
    idSchema,
  );
  expect(
    (
      await callTrpc(
        "submissions.submit",
        { ...next, fileAnswers: { slides: uploaded.id } },
        owner.cookie,
      )
    ).status,
  ).toBe(200);
});

function uploadInput(input: {
  slug: string;
  cfpId: string;
  clientDraftId?: string;
  contentType: string;
  start: number[];
}) {
  const { start, ...rest } = input;
  return {
    clientDraftId: crypto.randomUUID(),
    ...rest,
    uploadId: crypto.randomUUID(),
    fieldKey: "slides",
    customAnswers: {},
    fileName: "slides",
    contentBase64: btoa(String.fromCharCode(...start)),
  };
}

async function createCall(slug: string, customFields: unknown[]) {
  const owner = await signIn(`${slug}-owner@example.com`);
  await callTrpc(
    "events.create",
    {
      name: "Data Systems Day",
      slug,
      startsOn: "2027-08-10",
      endsOn: "2027-08-12",
      timezone: "Europe/Berlin",
    },
    owner.cookie,
  );
  const track = getResult(
    (
      await callTrpc(
        "tracks.create",
        { slug, name: "Data systems" },
        owner.cookie,
      )
    ).body,
    idSchema,
  );
  const definition = {
    slug,
    name: "Share your systems story",
    deadline: "2027-04-30T21:59:00Z",
    formats: ["Talk"],
    customFields,
  };
  const created = await callTrpc("cfps.createDraft", definition, owner.cookie);
  return { owner, trackId: track.id, definition, created };
}

async function openCall(slug: string, customFields: unknown[]) {
  const { owner, trackId, definition, created } = await createCall(
    slug,
    customFields,
  );
  const cfpId = getResult(created.body, idSchema).id;
  const opened = await callTrpc(
    "cfps.open",
    { ...definition, cfpId, expectedDeadline: definition.deadline },
    owner.cookie,
  );
  expect(opened.status).toBe(200);
  return { slug, cfpId, owner, trackId };
}
