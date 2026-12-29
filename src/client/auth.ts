import { emailOTPClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

const REPLY_TIMEOUT_MS = 15_000;

export const authClient = createAuthClient({
  baseURL: window.location.origin,
  basePath: "/api/auth",
  fetchOptions: {
    // A request that never settles would leave its control disabled for good.
    // The client's own timeout option skips requests that carry an abort
    // signal, and every read by the session store does.
    // It uses one controller because AbortSignal.any is missing from browsers
    // the build still targets.
    customFetchImpl: (input, init) => {
      const controller = new AbortController();
      const abort = () => controller.abort();
      window.setTimeout(abort, REPLY_TIMEOUT_MS);
      if (init?.signal?.aborted) abort();
      init?.signal?.addEventListener("abort", abort, { once: true });
      return fetch(input, { ...init, signal: controller.signal });
    },
  },
  plugins: [emailOTPClient()],
});
