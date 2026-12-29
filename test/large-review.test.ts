import { describe, expect, test } from "vitest";
import { z } from "zod";

import {
  createLargeEvent,
  inviteReviewer,
  mutate,
  proposalInput,
  read,
  submit,
  uploadPdf,
} from "./large-event";
import { signIn } from "./support";

// Intent: the combined QA report's finding that Home and Review stopped
// loading at 101 proposals.
const filesSchema = z.array(
  z.object({ id: z.string(), fieldKey: z.string(), fileName: z.string() }),
);
const boardSchema = z.object({
  submissions: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      fileAnswers: filesSchema,
    }),
  ),
});
const mineSchema = z.array(
  z.object({
    submission: z.object({ id: z.string(), fileAnswers: filesSchema }),
  }),
);
const outline = {
  key: "outline",
  label: "Outline",
  type: "file",
  required: false,
  acceptedTypes: ["application/pdf"],
  maxSizeMb: 1,
};

describe("large review rounds", () => {
  test("keeps Home, the board and assigned reviews complete at 100, 101 and 199 proposals", async () => {
    const owner = await signIn("large-board-owner@example.com");
    const applicant = await signIn("large-board-applicant@example.com");
    const reviewer = await signIn("large-board-reviewer@example.com");
    const event = await createLargeEvent(owner.cookie, "large-board", [
      outline,
    ]);
    await inviteReviewer(
      event,
      reviewer.cookie,
      "large-board-reviewer@example.com",
    );
    const files = new Map<string, string>();
    const submissionIds: string[] = [];

    for (const size of [100, 101, 199]) {
      while (submissionIds.length < size) {
        const input = proposalInput(event, submissionIds.length + 1);
        const attached = [1, 2, size].includes(submissionIds.length + 1);
        if (attached) {
          input.fileAnswers.outline = await uploadPdf(
            event,
            applicant.cookie,
            input.clientDraftId,
            "outline",
          );
        }
        const id = await submit(applicant.cookie, input);
        if (input.fileAnswers.outline) files.set(id, input.fileAnswers.outline);
        submissionIds.push(id);
        // The second proposal stays unassigned: its file is not this reviewer's.
        if (submissionIds.length !== 2) {
          await mutate(
            "reviews.assign",
            {
              slug: event.slug,
              submissionId: id,
              reviewerUserId: reviewer.userId,
            },
            owner.cookie,
          );
        }
      }

      const board = await read(
        "reviews.organizerBoard",
        { slug: event.slug },
        boardSchema,
        owner.cookie,
      );
      expect(new Set(board.submissions.map(({ id }) => id))).toEqual(
        new Set(submissionIds),
      );
      expect(board.submissions).toHaveLength(size);
      expect(
        board.submissions.flatMap(({ id, fileAnswers }) =>
          fileAnswers.map((file) => [id, file.id]),
        ),
      ).toEqual(expect.arrayContaining([...files]));
      expect(
        board.submissions.flatMap(({ fileAnswers }) => fileAnswers),
      ).toHaveLength(files.size);

      const workspace = await read(
        "events.workspace",
        { slug: event.slug },
        z.object({
          statuses: z.array(z.object({ key: z.string(), detail: z.string() })),
        }),
        owner.cookie,
      );
      expect(
        workspace.statuses.find(({ key }) => key === "review")?.detail,
      ).toBe(`0 of ${size - 1} assigned reviews complete`);

      const mine = await read(
        "reviews.mine",
        { slug: event.slug },
        mineSchema,
        reviewer.cookie,
      );
      expect(new Set(mine.map(({ submission }) => submission.id))).toEqual(
        new Set(submissionIds.filter((_, index) => index !== 1)),
      );
      expect(
        mine
          .flatMap(({ submission }) =>
            submission.fileAnswers.map((file) => [submission.id, file.id]),
          )
          .sort(),
      ).toEqual([...files].filter(([id]) => id !== submissionIds[1]).sort());
    }
  }, 60_000);
});
