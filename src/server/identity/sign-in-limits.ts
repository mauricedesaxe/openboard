import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";

import type { AuthenticationLimit } from "../../shared/authentication";
import type { Database } from "../database/client";

import { keyedDigest } from "./keyed-digest";

export type AuthenticationAction = "send-code" | "verify-code";

type Rule = { limit: AuthenticationLimit; max: number; windowMs: number };

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

// The recipient rule and the hourly network rule equal the most that three
// requests a minute from one network allowed before people sharing a network
// were told apart. Only the short burst is wider.
export const AUTHENTICATION_LIMITS: readonly Rule[] = [
  { limit: "recipient", max: 3, windowMs: MINUTE_MS },
  { limit: "network", max: 30, windowMs: MINUTE_MS },
  { limit: "network", max: 180, windowMs: HOUR_MS },
];
const LONGEST_WINDOW_MS = HOUR_MS;

type AttemptOutcome =
  | { allowed: true }
  | { allowed: false; limit: AuthenticationLimit; retryAfterSeconds: number };

const attemptRowSchema = z.object({ attempted_at: z.number().int() });

export async function reserveAuthenticationAttempt(
  database: Database,
  attempt: {
    action: AuthenticationAction;
    keySecret: string;
    network: string;
    now: number;
    recipient: string;
  },
): Promise<AttemptOutcome> {
  const { action, keySecret, network, now, recipient } = attempt;
  const [networkKey, recipientKey] = await Promise.all([
    keyedDigest(keySecret, `authentication:network:${network}`),
    keyedDigest(keySecret, `authentication:recipient:${recipient}`),
  ]);
  const matching = (rule: Rule): SQL => sql`
    FROM authentication_attempts
    WHERE action = ${action}
      AND network_key = ${networkKey}
      AND attempted_at > ${now - rule.windowMs}
      ${rule.limit === "recipient" ? sql`AND recipient_key = ${recipientKey}` : sql``}
  `;

  await database.run(sql`
    DELETE FROM authentication_attempts
    WHERE attempted_at <= ${now - LONGEST_WINDOW_MS}
  `);
  // One statement checks every rule and records the attempt, so simultaneous
  // requests cannot all pass on the same count.
  const reserved = await database.run(sql`
    INSERT INTO authentication_attempts
      (action, network_key, recipient_key, attempted_at)
    SELECT ${action}, ${networkKey}, ${recipientKey}, ${now}
    WHERE ${sql.join(
      AUTHENTICATION_LIMITS.map(
        (rule) => sql`(SELECT COUNT(*) ${matching(rule)}) < ${rule.max}`,
      ),
      sql` AND `,
    )}
  `);
  if (reserved.meta.changes === 1) return { allowed: true };

  let refusal: { limit: AuthenticationLimit; retryAt: number } = {
    limit: "network",
    retryAt: now,
  };
  for (const rule of AUTHENTICATION_LIMITS) {
    // A rule opens again when its max-th most recent attempt leaves the window.
    const blocking = await database.run(sql`
      SELECT attempted_at ${matching(rule)}
      ORDER BY attempted_at DESC
      LIMIT 1 OFFSET ${rule.max - 1}
    `);
    const row = attemptRowSchema.safeParse(blocking.results[0]);
    if (!row.success) continue;
    const retryAt = row.data.attempted_at + rule.windowMs;
    if (retryAt > refusal.retryAt) refusal = { limit: rule.limit, retryAt };
  }
  return {
    allowed: false,
    limit: refusal.limit,
    retryAfterSeconds: Math.max(1, Math.ceil((refusal.retryAt - now) / 1000)),
  };
}
