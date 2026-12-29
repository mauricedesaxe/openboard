import { z } from "zod";

import type { DraftStores } from "./proposal-draft-store";

// What a history entry says about the draft to open.
export type ProposalArrival = {
  draftId?: string | undefined;
  returnId?: string | null | undefined;
  // Whose submission the server refused because someone else had signed in.
  refusedUserId?: string | undefined;
};

export const proposalArrivalSchema = z.object({
  draftId: z.string().optional().catch(undefined),
  returnId: z.string().optional().catch(undefined),
  refusedUserId: z.string().optional().catch(undefined),
});

export function browserDraftStores(): DraftStores {
  return { tab: window.sessionStorage, browser: window.localStorage };
}
