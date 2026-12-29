import {
  MutationCache,
  QueryCache,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink } from "@trpc/client";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { z } from "zod";

import type { AppRouter } from "../server/trpc";

import { authClient } from "./auth";
import { forgetPendingSignIns } from "./code-request";
import {
  IdentityContext,
  IdentityLiveContext,
  type Identity,
  type SignOutResult,
} from "./identity";
import {
  initialIdentityScope,
  nextIdentityScope,
  type SessionUser,
  type SettledUser,
} from "./identity-scope";
import { browserDraftStores } from "./proposal-arrival";
import { secureTabForUser } from "./proposal-drafts";
import { attemptAuthentication } from "./sign-in-failure";
import { forgetOthersReturn } from "./sign-in-return";
import { TRPCProvider } from "./trpc";

const sessionStateSchema = z.object({ error: z.unknown() });
const requestErrorSchema = z.object({
  data: z.object({ httpStatus: z.number() }),
});

export function IdentityProvider({ children }: { children: ReactNode }) {
  const session = authClient.useSession();
  const [ended, setEnded] = useState<{ generation: number; id?: string }>();
  const [scope, setScope] = useState(initialIdentityScope);

  let observed: SettledUser;
  if (session.data && session.data.session.id !== ended?.id) {
    observed = session.data.user;
  } else if (session.data || (!session.isPending && !session.error)) {
    observed = null;
  }
  // Setting state while rendering makes React discard this pass, so no child
  // is ever committed with the earlier person's scope.
  const next = nextIdentityScope(scope, observed);
  if (next !== scope) setScope(next);

  const { generation } = next;
  const userId = next.user?.id;
  useEffect(() => {
    if (!userId) return;
    forgetOthersReturn(window.sessionStorage, userId);
    forgetPendingSignIns(window.sessionStorage);
    secureTabForUser(browserDraftStores(), userId);
  }, [userId]);

  const { refetch } = session;
  const sessionId = session.data?.session.id;
  const signOut = useCallback(async (): Promise<SignOutResult> => {
    const attempt = await attemptAuthentication(() => authClient.signOut());
    // The server may have ended the session even though its reply was lost.
    const actual = attempt.ok ? "signed-out" : (await readSession()).status;
    if (actual === "signed-out") {
      setEnded({ generation, ...(sessionId ? { id: sessionId } : {}) });
      return { ok: true };
    }
    return {
      ok: false,
      message:
        actual === "signed-in"
          ? "Sign out didn’t finish. You’re still signed in. Try again."
          : "We couldn’t confirm that you’re signed out. Check your connection and try again.",
    };
  }, [generation, sessionId]);
  const confirmSignedIn = useConfirmSignedIn(refetch);
  const retry = useCallback(() => void refetch(), [refetch]);

  const identity = useMemo(
    () => ({
      confirmSignedIn,
      retry,
      signOut,
      signedOutByChoice:
        next.user === null && ended?.generation === generation - 1,
      unavailable:
        next.user === undefined && !session.isPending && Boolean(session.error),
      user: next.user,
    }),
    [
      confirmSignedIn,
      ended,
      generation,
      next.user,
      retry,
      session.error,
      session.isPending,
      signOut,
    ],
  );

  return (
    <IdentityContext value={identity}>
      <PrivateScope key={generation} onSessionRejected={retry}>
        {children}
      </PrivateScope>
    </IdentityContext>
  );
}

function useConfirmSignedIn(
  refetch: () => Promise<void>,
): Identity["confirmSignedIn"] {
  return useCallback<Identity["confirmSignedIn"]>(
    async (email, onConfirmed) => {
      const session = await readSession();
      // Another person's session may still be live in this browser.
      if (
        session.status !== "signed-in" ||
        session.user.email !== email.trim().toLowerCase()
      ) {
        return false;
      }
      onConfirmed(session.user);
      await refetch();
      // refetch reports failure only through the store.
      const state: unknown = authClient.$store.atoms.session?.get();
      return sessionStateSchema.safeParse(state).data?.error === null;
    },
    [refetch],
  );
}

function PrivateScope({
  children,
  onSessionRejected,
}: {
  children: ReactNode;
  onSessionRejected: () => void;
}) {
  const [scope] = useState(() => createPrivateScope(onSessionRejected));
  useLayoutEffect(() => {
    scope.open();
    return scope.close;
  }, [scope]);

  return (
    <IdentityLiveContext value={scope.isLive}>
      <TRPCProvider
        trpcClient={scope.trpcClient}
        queryClient={scope.queryClient}
      >
        <QueryClientProvider client={scope.queryClient}>
          {children}
        </QueryClientProvider>
      </TRPCProvider>
    </IdentityLiveContext>
  );
}

function createPrivateScope(onSessionRejected: () => void) {
  let live = true;
  const onError = (error: Error) => {
    if (live && httpStatus(error) === 401) onSessionRejected();
  };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: shouldRetryQuery } },
    mutationCache: new MutationCache({ onError }),
    queryCache: new QueryCache({ onError }),
  });
  const trpcClient = createTRPCClient<AppRouter>({
    links: [
      httpBatchLink({
        url: "/api/trpc",
        // Work that outlives its person must not go on under the next cookie.
        fetch: async (input, init) => {
          if (!live) throw new Error("The signed-in account changed.");
          // tRPC types its own fetch options; the browser accepts the same ones.
          return fetch(input, init as RequestInit);
        },
      }),
    ],
  });
  return {
    close: () => {
      live = false;
      // StrictMode closes and reopens a scope that is still in use.
      window.setTimeout(() => {
        if (!live) queryClient.clear();
      }, 0);
    },
    isLive: () => live,
    open: () => {
      live = true;
    },
    queryClient,
    trpcClient,
  };
}

type SessionReading =
  | { status: "signed-in"; user: SessionUser }
  | { status: "signed-out" }
  | { status: "unknown" };

async function readSession(): Promise<SessionReading> {
  try {
    const { data, error } = await authClient.getSession();
    if (error) return { status: "unknown" };
    return data
      ? { status: "signed-in", user: data.user }
      : { status: "signed-out" };
  } catch {
    return { status: "unknown" };
  }
}

function httpStatus(error: Error): number | undefined {
  return requestErrorSchema.safeParse(error).data?.data.httpStatus;
}

function shouldRetryQuery(failureCount: number, error: Error): boolean {
  const status = httpStatus(error);
  return failureCount < 3 && (status === undefined || status >= 500);
}
