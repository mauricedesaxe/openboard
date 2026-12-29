import { z } from "zod";

const PRIVATE_RETURN_KEY = "openboard:private-return";

const privateReturnSchema = z.object({
  path: z.string(),
  reason: z.enum(["signed-out", "session-ended"]),
  userId: z.string(),
});

type PrivateReturn = z.infer<typeof privateReturnSchema>;
type TabStorage = Pick<Storage, "getItem" | "removeItem" | "setItem">;
type TabHistory = Pick<History, "replaceState" | "state">;

const ownedEntrySchema = z.object({ privateOwner: z.string() });

export function safeReturnTo(value: string | null): string {
  return value?.startsWith("/") && !value.startsWith("//") ? value : "/";
}

/**
 * Marks the open history entry as a page this person was using. The mark lives
 * in the entry, so Back, Forward and a reload find it after they have left,
 * while a link opened later starts an entry of its own without one.
 */
export function ownHistoryEntry(history: TabHistory, userId: string): void {
  const state: unknown = history.state;
  history.replaceState(
    { ...(state instanceof Object ? state : {}), privateOwner: userId },
    "",
  );
}

export function historyEntryOwner(
  history: Pick<History, "state">,
): string | undefined {
  return ownedEntrySchema.safeParse(history.state).data?.privateOwner;
}

export function forgetOthersReturn(storage: TabStorage, userId: string): void {
  if (readPrivateReturn(storage)?.userId !== userId) {
    storage.removeItem(PRIVATE_RETURN_KEY);
  }
}

/**
 * Leaves a private page for sign-in and returns the address to open. A page
 * somebody was using is kept out of the address and tied to that person. A
 * link nobody has opened while signed in stays an ordinary return.
 */
export function leaveForSignIn(
  storage: TabStorage,
  owner: string | undefined,
  path: string,
  reason: PrivateReturn["reason"],
): string {
  if (!owner) return `/sign-in?returnTo=${encodeURIComponent(path)}`;
  storage.setItem(
    PRIVATE_RETURN_KEY,
    JSON.stringify({ path, reason, userId: owner } satisfies PrivateReturn),
  );
  return "/sign-in";
}

export function forgetPrivateReturn(storage: TabStorage): void {
  storage.removeItem(PRIVATE_RETURN_KEY);
}

export function returnAfterSignIn(
  storage: TabStorage,
  requested: string | null,
  userId: string,
): string {
  if (requested !== null) return safeReturnTo(requested);
  const saved = readPrivateReturn(storage);
  return saved?.userId === userId ? safeReturnTo(saved.path) : "/";
}

export function sessionEndedUnexpectedly(storage: TabStorage): boolean {
  return readPrivateReturn(storage)?.reason === "session-ended";
}

function readPrivateReturn(storage: TabStorage): PrivateReturn | undefined {
  const stored = storage.getItem(PRIVATE_RETURN_KEY);
  if (!stored) return undefined;
  try {
    return privateReturnSchema.safeParse(JSON.parse(stored)).data;
  } catch {
    return undefined;
  }
}
