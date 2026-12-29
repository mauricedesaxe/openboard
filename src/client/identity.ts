import { createContext, useCallback, useContext, useState } from "react";
import { useNavigate, type NavigateOptions, type To } from "react-router";

import type { SessionUser, SettledUser } from "./identity-scope";

export type SignOutResult = { ok: true } | { ok: false; message: string };

export type Identity = {
  /**
   * Reads the session again; false when this person could not be opened.
   * `onConfirmed` runs before the signed-in app replaces the page.
   */
  confirmSignedIn: (
    email: string,
    onConfirmed: (user: SessionUser) => void,
  ) => Promise<boolean>;
  retry: () => void;
  signOut: () => Promise<SignOutResult>;
  signedOutByChoice: boolean;
  unavailable: boolean;
  user: SettledUser;
};

export const IdentityContext = createContext<Identity | undefined>(undefined);
export const IdentityLiveContext = createContext<() => boolean>(() => true);

export function useIdentity(): Identity {
  const identity = useContext(IdentityContext);
  if (!identity) throw new Error("The identity provider is missing.");
  return identity;
}

export function useSignOut() {
  const { signOut } = useIdentity();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  async function start() {
    setError(undefined);
    setPending(true);
    const result = await signOut();
    // A finished sign-out replaces this page, so only a failure frees it.
    if (result.ok) return;
    setError(result.message);
    setPending(false);
  }
  return { error, pending, start };
}

/** Drops navigation asked for by work an earlier person started. */
export function useIdentityNavigate(): (
  to: To,
  options?: NavigateOptions,
) => void {
  const navigate = useNavigate();
  const isLive = useContext(IdentityLiveContext);
  return useCallback(
    (to, options) => {
      if (isLive()) void navigate(to, options);
    },
    [isLive, navigate],
  );
}
