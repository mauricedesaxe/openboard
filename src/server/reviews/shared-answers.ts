import { eq, inArray, type SQLWrapper } from "drizzle-orm";

import {
  answersSharedWithReviewers,
  customFieldsSchema,
  type SharedAnswer,
} from "../../shared/cfps";
import { proposalAnswersSchema } from "../../shared/submissions";
import type { Database } from "../database/client";
import { cfps, formResponses } from "../database/schema";

export async function listSharedAnswers(
  database: Database,
  submissionIds: SQLWrapper,
): Promise<Map<string, SharedAnswer[]>> {
  const rows = await database
    .select({
      submissionId: formResponses.submissionId,
      answersJson: formResponses.answersJson,
      customFieldsJson: cfps.customFieldsJson,
    })
    .from(formResponses)
    .innerJoin(cfps, eq(cfps.id, formResponses.cfpId))
    .where(inArray(formResponses.submissionId, submissionIds));
  return new Map(
    rows.map(({ submissionId, answersJson, customFieldsJson }) => [
      submissionId,
      answersSharedWithReviewers(
        customFieldsSchema.parse(JSON.parse(customFieldsJson)),
        proposalAnswersSchema.parse(JSON.parse(answersJson)),
      ),
    ]),
  );
}
