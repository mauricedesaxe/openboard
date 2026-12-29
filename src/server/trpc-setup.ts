import { initTRPC, TRPCError } from "@trpc/server";

import type { UserId } from "../shared/events";

import type { AppConfig } from "./config";
import type { Database } from "./database/client";
import type { Auth } from "./identity/auth";

type Context = {
  auth: Auth;
  config: AppConfig;
  database: Database;
  files: R2Bucket;
  request: Request;
};

export async function createTrpcContext(context: Context) {
  const session = await context.auth.api.getSession({
    headers: context.request.headers,
  });
  return { ...context, session };
}

const unexpectedFailureMessage = "Something went wrong. Try again in a moment.";

type TrpcContext = Awaited<ReturnType<typeof createTrpcContext>>;

export const trpc = initTRPC.context<TrpcContext>().create({
  isDev: false,
  errorFormatter: ({ error, shape }) =>
    // tRPC wraps an unexpected throw and copies its message, which for a
    // database failure holds the statement and its bound values. Errors raised
    // here on purpose carry no cause and keep their own message.
    error.code === "INTERNAL_SERVER_ERROR" && error.cause
      ? { ...shape, message: unexpectedFailureMessage }
      : shape,
});

export const authenticatedProcedure = trpc.procedure.use(
  async ({ ctx, next }) => {
    if (!ctx.session) {
      throw new TRPCError({
        code: "UNAUTHORIZED",
        message: "Sign in to continue.",
      });
    }

    return next({
      ctx: {
        ...ctx,
        session: ctx.session,
        // A session's user id comes from the sign-in store, which issues them.
        userId: ctx.session.user.id as UserId,
      },
    });
  },
);
