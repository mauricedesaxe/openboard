import { z } from "zod";

export const AUTHENTICATION_RATE_LIMITED = "AUTHENTICATION_RATE_LIMITED";

export const authenticationLimitSchema = z.enum(["recipient", "network"]);

export type AuthenticationLimit = z.infer<typeof authenticationLimitSchema>;

export const authenticationRateLimitSchema = z.object({
  code: z.literal(AUTHENTICATION_RATE_LIMITED),
  limit: authenticationLimitSchema,
  retryAfterSeconds: z.number().int().positive(),
});
