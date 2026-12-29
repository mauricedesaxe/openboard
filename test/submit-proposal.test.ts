import { describe, expect, test } from "vitest";
import { z } from "zod";

import { cfpSchema } from "../src/shared/cfps";

import {
  callTrpc,
  getResult,
  signIn,
  testEnvironment,
  workerFetch,
} from "./support";

const idSchema = z.object({ id: z.string() });
const submissionSchema = z.object({
  id: z.string(),
  status: z.enum(["active", "withdrawn"]),
  revision: z.number().int().positive(),
  event: z.object({ name: z.string(), slug: z.string() }),
  cfp: z.object({ id: z.string(), name: z.string() }),
  title: z.string(),
  abstract: z.string(),
  format: z.string(),
  track: z.object({ id: z.string(), name: z.string() }),
  form: z.object({
    deadline: z.string(),
    formats: z.array(z.string()),
    tracks: z.array(
      z.object({ id: z.string(), name: z.string(), archived: z.boolean() }),
    ),
    customFields: z.array(z.object({ key: z.string() }).passthrough()),
  }),
  proposedSpeakers: z.array(
    z.object({ id: z.string(), name: z.string(), email: z.string() }),
  ),
  customAnswers: z.record(z.string(), z.string()),
  fileAnswers: z.record(
    z.string(),
    z.object({
      id: z.string(),
      fileName: z.string(),
      contentType: z.string(),
      sizeBytes: z.number(),
      url: z.string(),
    }),
  ),
  decision: z.object({
    status: z.enum(["pending", "accepted", "declined"]),
  }),
  confirmation: z.object({ status: z.literal("recorded") }),
  permissions: z.object({ canEdit: z.boolean(), canWithdraw: z.boolean() }),
});

describe("submit a proposal through the local-first flow", () => {
  test("validates and persists a final proposal for its owner", async () => {
    const slug = "proposal-flow-2027";
    const owner = await signIn("proposal-event-owner@example.com");
    const submitter = await signIn("proposal-submit-owner@example.com");
    const unrelated = await signIn("proposal-unrelated@example.com");
    const event = getResult(
      (
        await callTrpc(
          "events.create",
          {
            name: "Proposal Flow Conference",
            slug,
            startsOn: "2027-08-10",
            endsOn: "2027-08-12",
            timezone: "Europe/Berlin",
          },
          owner.cookie,
        )
      ).body,
      idSchema,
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
    const archivedTrack = getResult(
      (
        await callTrpc(
          "tracks.create",
          { slug, name: "Archive before submission" },
          owner.cookie,
        )
      ).body,
      idSchema,
    );
    const draft = getResult(
      (
        await callTrpc(
          "cfps.createDraft",
          {
            slug,
            name: "Share your systems story",
            deadline: "2027-04-30T21:59:00Z",
            formats: ["Talk", "Workshop"],
            customFields: [
              {
                key: "audience",
                label: "Audience",
                type: "single_select",
                required: true,
                options: ["Beginner", "Experienced"],
              },
              {
                key: "requirements",
                label: "Workshop requirements",
                type: "long_text",
                required: true,
                condition: { fieldKey: "audience", equals: "Experienced" },
              },
              {
                key: "notes",
                label: "Anything else?",
                type: "short_text",
                required: false,
              },
              {
                key: "outline",
                label: "Session outline",
                type: "file",
                required: true,
                acceptedTypes: ["application/pdf"],
                maxSizeMb: 1,
              },
              {
                key: "hidden_outline",
                label: "Experienced outline",
                type: "file",
                required: false,
                acceptedTypes: ["application/pdf"],
                maxSizeMb: 1,
                condition: { fieldKey: "audience", equals: "Experienced" },
              },
              {
                key: "slides",
                label: "Slides",
                type: "file",
                required: false,
                acceptedTypes: ["application/pdf"],
                maxSizeMb: 1,
              },
            ],
          },
          owner.cookie,
        )
      ).body,
      cfpSchema,
    );
    await callTrpc(
      "cfps.open",
      {
        slug,
        cfpId: draft.id,
        expectedDeadline: draft.deadline,
        name: draft.name,
        deadline: draft.deadline,
        formats: draft.formats,
        customFields: draft.customFields,
      },
      owner.cookie,
    );

    await expect(
      testEnvironment.DB.prepare(
        `INSERT INTO submissions
          (id, event_id, cfp_id, cfp_revision, owner_user_id, client_draft_id,
           track_id, title, abstract, format, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      )
        .bind(
          crypto.randomUUID(),
          event.id,
          draft.id,
          0,
          submitter.userId,
          crypto.randomUUID(),
          track.id,
          "Stale form",
          "This insert used a stale CFP revision.",
          "Talk",
          Date.now(),
          Date.now(),
        )
        .run(),
    ).rejects.toThrow(/stale_cfp/);

    const proposal = {
      slug,
      cfpId: draft.id,
      clientDraftId: crypto.randomUUID(),
      title: "Operating a calm data platform",
      abstract: "How a small team keeps a useful platform understandable.",
      format: "Talk",
      trackId: track.id,
      proposedSpeakers: [
        { name: "Sam Submitter", email: "speaker@example.com" },
      ],
      customAnswers: {
        audience: " Beginner ",
        requirements: "This hidden answer must not be persisted.",
        notes: "Bring questions.",
        removed_question: "This stale answer must not be persisted.",
      },
      fileAnswers: {},
    };
    expect((await callTrpc("submissions.submit", proposal)).status).toBe(401);
    await testEnvironment.DB.prepare(
      "UPDATE user SET email_verified = 0 WHERE id = ?",
    )
      .bind(submitter.userId)
      .run();
    expect(
      (await callTrpc("submissions.submit", proposal, submitter.cookie)).status,
    ).toBe(403);
    await testEnvironment.DB.prepare(
      "UPDATE user SET email_verified = 1 WHERE id = ?",
    )
      .bind(submitter.userId)
      .run();

    const invalidOption = await callTrpc(
      "submissions.submit",
      { ...proposal, customAnswers: { audience: "Everyone" } },
      submitter.cookie,
    );
    expect(invalidOption.status).toBe(400);
    const invalidType = await callTrpc(
      "submissions.uploadFile",
      {
        slug,
        cfpId: draft.id,
        clientDraftId: proposal.clientDraftId,
        uploadId: crypto.randomUUID(),
        fieldKey: "outline",
        customAnswers: proposal.customAnswers,
        fileName: "outline.txt",
        contentType: "text/plain",
        contentBase64: btoa("outline"),
      },
      submitter.cookie,
    );
    expect(invalidType.status).toBe(400);
    const forgedPdf = await callTrpc(
      "submissions.uploadFile",
      {
        slug,
        cfpId: draft.id,
        clientDraftId: proposal.clientDraftId,
        uploadId: crypto.randomUUID(),
        fieldKey: "outline",
        customAnswers: proposal.customAnswers,
        fileName: "outline.pdf",
        contentType: "application/pdf",
        contentBase64: btoa("not a PDF"),
      },
      submitter.cookie,
    );
    expect(forgedPdf.status).toBe(400);
    const excessive = await callTrpc(
      "submissions.uploadFile",
      {
        slug,
        cfpId: draft.id,
        clientDraftId: proposal.clientDraftId,
        uploadId: crypto.randomUUID(),
        fieldKey: "outline",
        customAnswers: proposal.customAnswers,
        fileName: "outline.pdf",
        contentType: "application/pdf",
        contentBase64: btoa("x".repeat(1_000_001)),
      },
      submitter.cookie,
    );
    expect(excessive.status).toBe(400);
    const uploadId = crypto.randomUUID();
    const uploadInput = {
      slug,
      cfpId: draft.id,
      clientDraftId: proposal.clientDraftId,
      uploadId,
      fieldKey: "outline",
      customAnswers: proposal.customAnswers,
      fileName: "outline.pdf",
      contentType: "application/pdf",
      contentBase64: btoa("%PDF-1.7 proposal outline"),
    };
    const uploaded = getResult(
      (await callTrpc("submissions.uploadFile", uploadInput, submitter.cookie))
        .body,
      z.object({ id: z.string(), fileName: z.string(), url: z.string() }),
    );
    const retriedUpload = getResult(
      (await callTrpc("submissions.uploadFile", uploadInput, submitter.cookie))
        .body,
      z.object({ id: z.string() }),
    );
    expect(retriedUpload.id).toBe(uploaded.id);
    const slides = getResult(
      (
        await callTrpc(
          "submissions.uploadFile",
          {
            ...uploadInput,
            uploadId: crypto.randomUUID(),
            fieldKey: "slides",
            fileName: "slides.pdf",
          },
          submitter.cookie,
        )
      ).body,
      z.object({ id: z.string() }),
    );
    const slidesObject = await testEnvironment.DB.prepare(
      "SELECT object_key AS objectKey FROM stored_files WHERE id = ?",
    )
      .bind(slides.id)
      .first<{ objectKey: string }>();
    expect(slidesObject).toBeTruthy();
    proposal.fileAnswers = { outline: uploaded.id, slides: slides.id };
    expect(
      (
        await callTrpc(
          "submissions.submit",
          {
            ...proposal,
            customAnswers: {
              audience: "Experienced",
              requirements: "",
            },
          },
          submitter.cookie,
        )
      ).status,
    ).toBe(400);
    await callTrpc(
      "tracks.archive",
      { slug, trackId: archivedTrack.id },
      owner.cookie,
    );
    expect(
      (
        await callTrpc(
          "submissions.submit",
          { ...proposal, trackId: archivedTrack.id },
          submitter.cookie,
        )
      ).status,
    ).toBe(400);

    const submittedResponse = await callTrpc(
      "submissions.submit",
      proposal,
      submitter.cookie,
    );
    expect(submittedResponse.status).toBe(200);
    const submitted = getResult(submittedResponse.body, submissionSchema);
    expect(submitted).toMatchObject({
      status: "active",
      event: { name: "Proposal Flow Conference", slug },
      cfp: { id: draft.id, name: "Share your systems story" },
      title: proposal.title,
      track: { id: track.id, name: "Data systems" },
      proposedSpeakers: proposal.proposedSpeakers,
      customAnswers: { audience: "Beginner", notes: "Bring questions." },
      fileAnswers: {
        outline: { id: uploaded.id, fileName: "outline.pdf" },
        slides: { id: slides.id, fileName: "slides.pdf" },
      },
      decision: { status: "pending" },
      confirmation: { status: "recorded" },
      permissions: { canEdit: true, canWithdraw: true },
    });
    expect(submitted.customAnswers).not.toHaveProperty("requirements");
    expect(submitted.customAnswers).not.toHaveProperty("removed_question");
    expect(submitted.fileAnswers).not.toHaveProperty("hidden_outline");
    expect((await workerFetch(uploaded.url)).status).toBe(404);
    const fileResponse = await workerFetch(uploaded.url, {
      headers: { Cookie: submitter.cookie },
    });
    expect(fileResponse.status).toBe(200);
    expect(new TextDecoder().decode(await fileResponse.arrayBuffer())).toBe(
      "%PDF-1.7 proposal outline",
    );
    expect(submitted.form).toMatchObject({
      deadline: draft.deadline,
      formats: draft.formats,
      tracks: [{ id: track.id, archived: false }],
    });

    const retried = getResult(
      (await callTrpc("submissions.submit", proposal, submitter.cookie)).body,
      submissionSchema,
    );
    expect(retried.id).toBe(submitted.id);
    expect(
      (
        await callTrpc(
          "submissions.get",
          { submissionId: submitted.id },
          unrelated.cookie,
          "query",
        )
      ).status,
    ).toBe(404);
    const reloaded = getResult(
      (
        await callTrpc(
          "submissions.get",
          { submissionId: submitted.id },
          submitter.cookie,
          "query",
        )
      ).body,
      submissionSchema,
    );
    expect(reloaded).toEqual(submitted);
    expect(
      getResult(
        (
          await callTrpc(
            "submissions.list",
            undefined,
            submitter.cookie,
            "query",
          )
        ).body,
        z.array(submissionSchema),
      ).map((submission) => submission.id),
    ).toEqual([submitted.id]);
    expect(
      getResult(
        (
          await callTrpc(
            "submissions.list",
            undefined,
            unrelated.cookie,
            "query",
          )
        ).body,
        z.array(submissionSchema),
      ),
    ).toEqual([]);

    expect(
      (
        await callTrpc(
          "cfps.updateDraft",
          {
            slug,
            cfpId: draft.id,
            expectedDeadline: draft.deadline,
            name: "Extended CFP",
            deadline: "2027-05-15T21:59:00Z",
            formats: draft.formats,
            customFields: draft.customFields,
          },
          owner.cookie,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await callTrpc(
          "cfps.updateDraft",
          {
            slug,
            cfpId: draft.id,
            expectedDeadline: draft.deadline,
            name: draft.name,
            deadline: draft.deadline,
            formats: ["Panel"],
            customFields: [],
          },
          owner.cookie,
        )
      ).status,
    ).toBe(409);

    // Either update may commit first, and the server drops answers to questions
    // the chosen audience is not asked, so each sends only answers it keeps.
    const competingUpdates = [
      {
        title: "Operating a calm platform",
        customAnswers: {
          audience: "Experienced",
          requirements: "A projector and a room with tables.",
        },
      },
      {
        title: "Operating a reliable platform",
        customAnswers: {
          audience: "Beginner",
          notes: "A whiteboard.",
        },
      },
    ];
    const updateResponses = await Promise.all(
      competingUpdates.map(({ title, customAnswers }) =>
        callTrpc(
          "submissions.updateOwn",
          {
            submissionId: submitted.id,
            expectedRevision: submitted.revision,
            title,
            abstract: proposal.abstract,
            format: proposal.format,
            trackId: proposal.trackId,
            customAnswers,
            fileAnswers: {
              outline: uploaded.id,
              slides: slides.id,
            },
          },
          submitter.cookie,
        ),
      ),
    );
    expect(updateResponses.map(({ status }) => status).sort()).toEqual([
      200, 409,
    ]);
    const winningIndex = updateResponses.findIndex(
      ({ status }) => status === 200,
    );
    if (winningIndex < 0)
      throw new Error("Expected one proposal update to win.");
    const winningUpdate = competingUpdates[winningIndex];
    if (!winningUpdate) throw new Error("Expected the winning proposal input.");
    const winningResponse = updateResponses[winningIndex];
    if (!winningResponse)
      throw new Error("Expected the winning proposal response.");
    const updated = getResult(winningResponse.body, submissionSchema);
    expect(updated).toMatchObject({
      revision: submitted.revision + 1,
      title: winningUpdate.title,
      customAnswers: winningUpdate.customAnswers,
    });
    const preserved = getResult(
      (
        await callTrpc(
          "submissions.get",
          { submissionId: submitted.id },
          submitter.cookie,
          "query",
        )
      ).body,
      submissionSchema,
    );
    expect(preserved).toMatchObject({
      revision: updated.revision,
      title: winningUpdate.title,
      customAnswers: winningUpdate.customAnswers,
    });

    const followUp = getResult(
      (
        await callTrpc(
          "submissions.updateOwn",
          {
            submissionId: submitted.id,
            expectedRevision: updated.revision,
            title: "Operating a recovered platform",
            abstract: proposal.abstract,
            format: proposal.format,
            trackId: proposal.trackId,
            customAnswers: winningUpdate.customAnswers,
            fileAnswers: { outline: uploaded.id },
          },
          submitter.cookie,
        )
      ).body,
      submissionSchema,
    );
    expect(followUp).toMatchObject({
      revision: updated.revision + 1,
      title: "Operating a recovered platform",
    });
    const removedSlides = await testEnvironment.DB.prepare(
      "SELECT COUNT(*) AS count FROM stored_files WHERE id = ?",
    )
      .bind(slides.id)
      .first<{ count: number }>();
    expect(removedSlides?.count).toBe(0);
    expect(
      await testEnvironment.FILES.get(slidesObject?.objectKey ?? ""),
    ).toBeNull();

    await testEnvironment.DB.prepare(
      "UPDATE decisions SET status = 'accept_queued' WHERE submission_id = ?",
    )
      .bind(submitted.id)
      .run();
    const queued = getResult(
      (
        await callTrpc(
          "submissions.get",
          { submissionId: submitted.id },
          submitter.cookie,
          "query",
        )
      ).body,
      submissionSchema,
    );
    expect(queued).toMatchObject({
      decision: { status: "pending" },
      permissions: { canEdit: true, canWithdraw: true },
    });

    expect(
      (
        await callTrpc(
          "submissions.withdrawOwn",
          { submissionId: submitted.id },
          unrelated.cookie,
        )
      ).status,
    ).toBe(404);
    const withdrawn = getResult(
      (
        await callTrpc(
          "submissions.withdrawOwn",
          { submissionId: submitted.id },
          submitter.cookie,
        )
      ).body,
      submissionSchema,
    );
    expect(withdrawn.status).toBe("withdrawn");
    expect(withdrawn).toMatchObject({
      decision: { status: "pending" },
      permissions: { canEdit: false, canWithdraw: false },
    });
    await expect(
      testEnvironment.DB.prepare(
        "UPDATE form_responses SET answers_json = ? WHERE submission_id = ?",
      )
        .bind('{"audience":"Experienced"}', submitted.id)
        .run(),
    ).rejects.toThrow(/submission_closed/);
    expect(
      (
        await callTrpc(
          "submissions.updateOwn",
          {
            submissionId: submitted.id,
            expectedRevision: withdrawn.revision,
            title: "Too late",
            abstract: proposal.abstract,
            format: proposal.format,
            trackId: proposal.trackId,
            customAnswers: { audience: "Beginner" },
            fileAnswers: { outline: uploaded.id },
          },
          submitter.cookie,
        )
      ).status,
    ).toBe(409);
    await callTrpc(
      "cfps.updateDraft",
      {
        slug,
        cfpId: draft.id,
        expectedDeadline: "2027-05-15T21:59:00Z",
        name: "Closed CFP",
        deadline: "2020-01-01T00:00:00Z",
        formats: draft.formats,
        customFields: draft.customFields,
      },
      owner.cookie,
    );
    expect(
      (await callTrpc("cfps.publicByEventSlug", { slug }, undefined, "query"))
        .status,
    ).toBe(404);
  });
});

async function openHarbourCfp(slug: string) {
  const owner = await signIn(`${slug}-owner@example.com`);
  await callTrpc(
    "events.create",
    {
      name: "Harbour Systems Conference",
      slug,
      startsOn: "2027-08-10",
      endsOn: "2027-08-12",
      timezone: "Europe/Berlin",
    },
    owner.cookie,
  );
  const [track, otherTrack] = await Promise.all(
    ["Web systems", "Operations"].map(async (name) =>
      getResult(
        (await callTrpc("tracks.create", { slug, name }, owner.cookie)).body,
        idSchema,
      ),
    ),
  );
  const draft = getResult(
    (
      await callTrpc(
        "cfps.createDraft",
        {
          slug,
          name: "Share your systems story",
          deadline: "2027-04-30T21:59:00Z",
          formats: ["Talk", "Workshop"],
          customFields: [
            {
              key: "notes",
              label: "Anything else?",
              type: "short_text",
              required: false,
            },
            {
              key: "outline",
              label: "Session outline",
              type: "file",
              required: false,
              acceptedTypes: ["application/pdf"],
              maxSizeMb: 1,
            },
          ],
        },
        owner.cookie,
      )
    ).body,
    cfpSchema,
  );
  await callTrpc(
    "cfps.open",
    {
      slug,
      cfpId: draft.id,
      expectedDeadline: draft.deadline,
      name: draft.name,
      deadline: draft.deadline,
      formats: draft.formats,
      customFields: draft.customFields,
    },
    owner.cookie,
  );
  if (!track || !otherTrack) throw new Error("Expected both tracks.");
  return { cfpId: draft.id, trackId: track.id, otherTrackId: otherTrack.id };
}

// A timed-out test keeps writing to the database this file shares, so counts stay with one call and
// one uploader.
async function countProposalRows(cfpId: string, uploaderUserId: string) {
  return testEnvironment.DB.prepare(
    `SELECT
      (SELECT COUNT(*) FROM submissions WHERE cfp_id = ?1) AS submissions,
      (SELECT COUNT(*) FROM submission_file_uploads WHERE cfp_id = ?1) AS uploads,
      (SELECT COUNT(*) FROM stored_files WHERE uploaded_by_user_id = ?2) AS files,
      (SELECT COUNT(*) FROM submission_speaker_invitations AS invitation
        JOIN submission_speakers AS speaker ON speaker.id = invitation.submission_speaker_id
        JOIN submissions ON submissions.id = speaker.submission_id
        WHERE submissions.cfp_id = ?1) AS invitations,
      (SELECT COUNT(*) FROM communications
        JOIN submissions ON submissions.id = communications.submission_id
        WHERE submissions.cfp_id = ?1) AS communications`,
  )
    .bind(cfpId, uploaderUserId)
    .first();
}

// Intent: approved QA problem H04. A receipt answers only a true retry of identical content,
// including files and speakers.
test("reuses a receipt only when every part of the request is the same", async () => {
  const slug = "harbour-receipts";
  const { cfpId, trackId, otherTrackId } = await openHarbourCfp(slug);
  const submitter = await signIn("harbour-submitter@example.com");
  const clientDraftId = crypto.randomUUID();
  async function upload(fileName: string, content: string) {
    return getResult(
      (
        await callTrpc(
          "submissions.uploadFile",
          {
            slug,
            cfpId,
            clientDraftId,
            uploadId: crypto.randomUUID(),
            fieldKey: "outline",
            customAnswers: {},
            fileName,
            contentType: "application/pdf",
            contentBase64: btoa(content),
          },
          submitter.cookie,
        )
      ).body,
      idSchema,
    ).id;
  }
  const speaker = { name: "Ada Moreno", email: "ada-harbour@example.com" };
  const request = {
    slug,
    cfpId,
    clientDraftId,
    title: "Keeping ferries on time",
    abstract: "How a small harbour team rebuilt its timetable service.",
    format: "Talk",
    trackId,
    proposedSpeakers: [speaker],
    customAnswers: { notes: "Bring questions." },
    fileAnswers: { outline: await upload("outline.pdf", "%PDF-1.7 ferries") },
  };
  async function submit(change: object = {}) {
    const response = await callTrpc(
      "submissions.submit",
      { ...request, ...change },
      submitter.cookie,
    );
    return getResult(
      response.body,
      z.object({
        outcome: z.string(),
        id: z.string().optional(),
        submissionId: z.string().optional(),
      }),
    );
  }

  const receipt = await submit();
  expect(receipt.outcome).toBe("recorded");
  const recorded = await countProposalRows(cfpId, submitter.userId);
  expect(recorded).toEqual({
    submissions: 1,
    uploads: 0,
    files: 1,
    invitations: 1,
    communications: 1,
  });

  expect(await submit()).toMatchObject({ outcome: "recorded", id: receipt.id });
  expect(
    await submit({
      fileAnswers: { outline: await upload("outline.pdf", "%PDF-1.7 ferries") },
    }),
  ).toMatchObject({ outcome: "recorded", id: receipt.id });
  expect(await countProposalRows(cfpId, submitter.userId)).toEqual(recorded);

  const changes = {
    title: { title: "Keeping trams on time" },
    abstract: { abstract: "How a small tram team rebuilt its timetable." },
    format: { format: "Workshop" },
    track: { trackId: otherTrackId },
    "speaker name": { proposedSpeakers: [{ ...speaker, name: "Ada M." }] },
    "speaker email": {
      proposedSpeakers: [{ ...speaker, email: "grace-harbour@example.com" }],
    },
    "another speaker": {
      proposedSpeakers: [
        speaker,
        { name: "Grace Ito", email: "grace-harbour@example.com" },
      ],
    },
    answer: { customAnswers: { notes: "No questions." } },
    "no file": { fileAnswers: {} },
    "file bytes": {
      fileAnswers: { outline: await upload("outline.pdf", "%PDF-1.7 trams") },
    },
    "file name": {
      fileAnswers: { outline: await upload("final.pdf", "%PDF-1.7 ferries") },
    },
    "unknown file": { fileAnswers: { outline: crypto.randomUUID() } },
  };
  const beforeChanges = await countProposalRows(cfpId, submitter.userId);
  for (const [name, change] of Object.entries(changes)) {
    expect(await submit(change), name).toEqual({
      outcome: "different_request",
      submissionId: receipt.id,
    });
  }
  expect(await countProposalRows(cfpId, submitter.userId)).toEqual(
    beforeChanges,
  );

  const separate = await submit({
    ...changes.title,
    clientDraftId: crypto.randomUUID(),
    fileAnswers: {},
  });
  expect(separate.outcome).toBe("recorded");
  expect(separate.id).not.toBe(receipt.id);
});

// Intent: approved QA problem C01. A tab opened for one account, or before accounts were checked,
// never writes a proposal or file under whoever is signed in now.
test("refuses a draft that names no account or another account", async () => {
  const slug = "harbour-accounts";
  const { cfpId, trackId } = await openHarbourCfp(slug);
  const ada = await signIn("harbour-ada@example.com");
  const bea = await signIn("harbour-bea@example.com");
  const draft = { slug, cfpId, clientDraftId: crypto.randomUUID() };
  const before = await countProposalRows(cfpId, bea.userId);

  for (const draftOwnerUserId of [undefined, ada.userId]) {
    const responses = [
      await callTrpc(
        "submissions.submit",
        {
          ...draft,
          draftOwnerUserId,
          title: "Keeping ferries on time",
          abstract: "How a small harbour team rebuilt its timetable service.",
          format: "Talk",
          trackId,
          proposedSpeakers: [
            { name: "Ada Moreno", email: "harbour-ada@example.com" },
          ],
          customAnswers: {},
        },
        bea.cookie,
      ),
      await callTrpc(
        "submissions.uploadFile",
        {
          ...draft,
          draftOwnerUserId,
          uploadId: crypto.randomUUID(),
          fieldKey: "outline",
          customAnswers: {},
          fileName: "outline.pdf",
          contentType: "application/pdf",
          contentBase64: btoa("%PDF-1.7 ferries"),
        },
        bea.cookie,
      ),
    ];
    expect(responses.map(({ status }) => status)).toEqual([412, 412]);
  }
  expect(await countProposalRows(cfpId, bea.userId)).toEqual(before);
});
