import {
  index,
  integer,
  sqliteTable,
  sqliteView,
  text,
} from "drizzle-orm/sqlite-core";

import { decisionPublicationItems, events, submissions, user } from "./schema";

export const submissionAuthors = sqliteView("submission_authors", {
  submissionId: text("submission_id").notNull(),
  userId: text("user_id").notNull(),
}).existing();

export const countedReviews = sqliteView("counted_reviews", {
  assignmentId: text("assignment_id").notNull(),
  submissionId: text("submission_id").notNull(),
  score: integer("score").notNull(),
}).existing();

export const reviewHistoryEvents = sqliteTable(
  "review_history_events",
  {
    id: text("id").primaryKey(),
    eventId: text("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    submissionId: text("submission_id")
      .notNull()
      .references(() => submissions.id, { onDelete: "cascade" }),
    actorUserId: text("actor_user_id")
      .notNull()
      .references(() => user.id),
    action: text("action", {
      enum: ["outcome_cleared", "score_replaced"],
    }).notNull(),
    detailJson: text("detail_json").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("review_history_events_submission_id_idx").on(table.submissionId),
  ],
);

export const reviewAuditEvents = sqliteTable(
  "review_audit_events",
  {
    id: text("id").primaryKey(),
    eventId: text("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    actorUserId: text("actor_user_id")
      .notNull()
      .references(() => user.id),
    publicationItemId: text("publication_item_id")
      .notNull()
      .unique()
      .references(() => decisionPublicationItems.id, { onDelete: "cascade" }),
    action: text("action").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("review_audit_events_event_id_idx").on(table.eventId)],
);
