import { z } from "zod";

import { eventInputSchema } from "./events";

export type InvitationId = string & { readonly __brand: "InvitationId" };
export type EventRoleId = string & { readonly __brand: "EventRoleId" };

export const eventRoleSchema = z.enum(["organizer", "reviewer"]);
export type EventRole = z.infer<typeof eventRoleSchema>;

export const invitationSecretSchema = z
  .string()
  .length(64)
  .regex(/^[a-f0-9]+$/);

export const inviteEventTeamSchema = z.object({
  slug: eventInputSchema.shape.slug,
  email: z.email().trim().toLowerCase(),
  role: eventRoleSchema,
  replacesInvitationId: z
    .string()
    .transform((value) => value as InvitationId)
    .optional(),
});

export const invitationSecretInputSchema = z.object({
  secret: invitationSecretSchema,
});

export const revokeEventRoleSchema = z.object({
  slug: eventInputSchema.shape.slug,
  roleId: z.string().transform((value) => value as EventRoleId),
  explainedImpact: z.object({
    assignments: z.number().int().nonnegative(),
    scores: z.number().int().nonnegative(),
  }),
});

export type RevokeEventRoleInput = z.infer<typeof revokeEventRoleSchema>;

export const revokeInvitationSchema = z.object({
  slug: eventInputSchema.shape.slug,
  invitationId: z.string().transform((value) => value as InvitationId),
});

type TeamPerson = { id: string; email: string };
type TeamGrant = { id: string; userId: string; email: string; role: EventRole };

export type TeamMember = {
  userId: string;
  email: string;
  owner: boolean;
  grants: Array<{ id: string; role: EventRole }>;
};

/** One entry per person, the owner first, keeping every separate role grant. */
export function groupTeamMembers(
  owner: TeamPerson | undefined,
  roles: TeamGrant[],
): TeamMember[] {
  const members = new Map<string, TeamMember>();
  if (owner) {
    members.set(owner.id, {
      userId: owner.id,
      email: owner.email,
      owner: true,
      grants: [],
    });
  }
  for (const { id, userId, email, role } of roles) {
    const member = members.get(userId) ?? {
      userId,
      email,
      owner: false,
      grants: [],
    };
    member.grants.push({ id, role });
    members.set(userId, member);
  }
  return [...members.values()];
}
