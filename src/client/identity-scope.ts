export type SessionUser = { email: string; id: string };

/** `undefined` while the session has never been read, `null` when signed out. */
export type SettledUser = SessionUser | null | undefined;

/**
 * Everything private in the browser belongs to one generation. The generation
 * keys the whole app, so a new one starts with no earlier person's state.
 */
export type IdentityScope = { generation: number; user: SettledUser };

export const initialIdentityScope: IdentityScope = {
  generation: 0,
  user: undefined,
};

export function nextIdentityScope(
  scope: IdentityScope,
  observed: SettledUser,
): IdentityScope {
  if (observed === undefined || observed?.id === scope.user?.id) {
    return observed === null && scope.user === undefined
      ? { ...scope, user: null }
      : scope;
  }
  return {
    // The first reading adopts the opening generation: nobody came before it.
    generation:
      scope.user === undefined ? scope.generation : scope.generation + 1,
    user: observed,
  };
}
