import { describe, expect, test } from "vitest";
import { z } from "zod";

import {
  createLargeEvent,
  expectNothingStored,
  mutate,
  proposalInput,
  read,
  speakers,
  storedRows,
  submit,
  uploadPdf,
} from "./large-event";
import { callTrpc, signIn } from "./support";

// Intent: the combined QA report's finding that a panel within the 20-speaker
// limit failed from its 13th speaker.
const submissionSchema = z.object({
  id: z.string(),
  revision: z.number(),
  proposedSpeakers: z.array(
    z.object({
      email: z.string().nullable(),
      invitation: z.object({ status: z.string() }).nullable(),
    }),
  ),
  fileAnswers: z.record(z.string(), z.object({ id: z.string() })),
});

describe("large proposals", () => {
  test("accepts panels up to 20 speakers, once, and stores nothing for a 21st", async () => {
    const owner = await signIn("panel-owner@example.com");
    const applicant = await signIn("panel-applicant@example.com");
    const event = await createLargeEvent(owner.cookie, "large-panels");
    for (const size of [12, 13, 20]) {
      const panel = speakers(`panel-${size}`, size);
      const input = proposalInput(event, size, panel);
      const id = await submit(applicant.cookie, input);
      const stored = await read(
        "submissions.get",
        { submissionId: id },
        submissionSchema,
        applicant.cookie,
      );
      expect(stored.proposedSpeakers).toEqual(
        panel.map(({ email }) => ({
          email,
          invitation: { status: "pending" },
        })),
      );

      const rows = await storedRows();
      expect(await submit(applicant.cookie, input)).toBe(id);
      expect(await storedRows()).toEqual(rows);
    }

    const before = await storedRows();
    const rejected = await callTrpc(
      "submissions.submit",
      proposalInput(event, 21, speakers("panel-21", 21)),
      applicant.cookie,
    );
    expect(rejected.status).toBe(400);
    expect(await storedRows()).toEqual(before);
  });

  test("stores nothing whichever speaker or invitation of 20 fails", async () => {
    const owner = await signIn("panel-rollback-owner@example.com");
    const applicant = await signIn("panel-rollback-applicant@example.com");
    const event = await createLargeEvent(owner.cookie, "panel-rollback");
    const input = proposalInput(event, 1, speakers("rollback", 20));
    for (const table of [
      "submission_speakers",
      "submission_speaker_invitations",
    ]) {
      for (let after = 0; after < 20; after += 1) {
        await expectNothingStored(table, after, () =>
          callTrpc("submissions.submit", input, applicant.cookie),
        );
      }
    }
    await submit(applicant.cookie, input);
  });

  test("keeps every file of a form that uses all 30 questions for uploads", async () => {
    const owner = await signIn("files-owner@example.com");
    const applicant = await signIn("files-applicant@example.com");
    const keys = Array.from({ length: 30 }, (_, index) => `file_${index + 1}`);
    const event = await createLargeEvent(
      owner.cookie,
      "large-attachments",
      keys.map((key) => ({
        key,
        label: key,
        type: "file",
        required: true,
        acceptedTypes: ["application/pdf"],
        maxSizeMb: 1,
      })),
    );
    const input = proposalInput(event, 1);
    for (const key of keys) {
      input.fileAnswers[key] = await uploadPdf(
        event,
        applicant.cookie,
        input.clientDraftId,
        key,
      );
    }
    const id = await submit(applicant.cookie, input);
    const stored = await read(
      "submissions.get",
      { submissionId: id },
      submissionSchema,
      applicant.cookie,
    );
    const storedIds = Object.fromEntries(
      Object.entries(stored.fileAnswers).map(([key, file]) => [key, file.id]),
    );
    expect(storedIds).toEqual(input.fileAnswers);

    await mutate(
      "submissions.updateOwn",
      {
        submissionId: id,
        title: "Edited title",
        abstract: input.abstract,
        format: input.format,
        trackId: input.trackId,
        customAnswers: {},
        fileAnswers: input.fileAnswers,
        expectedRevision: stored.revision,
      },
      applicant.cookie,
    );
    const edited = await read(
      "submissions.get",
      { submissionId: id },
      submissionSchema,
      applicant.cookie,
    );
    expect(Object.keys(edited.fileAnswers)).toHaveLength(30);
  });
});
