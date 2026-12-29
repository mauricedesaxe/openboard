import { useCallback, useSyncExternalStore } from "react";

const TICK_MS = 250;

/** Whole seconds until `retryAt`, rounded up so zero always means allowed. */
export function useSecondsUntil(retryAt: number | undefined): number {
  const subscribe = useCallback(
    (onTick: () => void) => {
      if (retryAt === undefined) return () => {};
      const timer = window.setInterval(onTick, TICK_MS);
      return () => window.clearInterval(timer);
    },
    [retryAt],
  );
  return useSyncExternalStore(subscribe, () =>
    retryAt === undefined
      ? 0
      : Math.max(0, Math.ceil((retryAt - Date.now()) / 1000)),
  );
}
