import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware, getIp } from "better-auth/api";
import { emailOTP } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { AUTHENTICATION_RATE_LIMITED } from "../../shared/authentication";
import type { AppConfig } from "../config";
import type { Database } from "../database/client";
import { schema, verification } from "../database/schema";
import { sendConfiguredEmail } from "../email/transport";
import { reportOperationalFailure } from "../observability";

import {
  reserveAuthenticationAttempt,
  type AuthenticationAction,
} from "./sign-in-limits";

const capturedCodes = new Map<string, string>();

const LIMITED_ACTIONS: Partial<Record<string, AuthenticationAction>> = {
  "/email-otp/send-verification-otp": "send-code",
  "/sign-in/email-otp": "verify-code",
};
const limitedBodySchema = z.object({ email: z.string() });

type AuthDependencies = {
  config: AppConfig;
  database: Database;
};

function limitAuthentication({ config, database }: AuthDependencies) {
  return createAuthMiddleware(async (context) => {
    const action = LIMITED_ACTIONS[context.path];
    if (!action) return;
    const body = limitedBodySchema.safeParse(context.body);
    const outcome = await reserveAuthenticationAttempt(database, {
      action,
      keySecret: config.authSecret,
      network:
        (context.request && getIp(context.request, context.context.options)) ||
        "unknown",
      now: Date.now(),
      recipient: body.success ? normalizeEmail(body.data.email) : "",
    });
    if (outcome.allowed) return;
    throw new APIError(
      "TOO_MANY_REQUESTS",
      {
        code: AUTHENTICATION_RATE_LIMITED,
        limit: outcome.limit,
        message: "Too many requests. Please try again later.",
        retryAfterSeconds: outcome.retryAfterSeconds,
      },
      { "Retry-After": String(outcome.retryAfterSeconds) },
    );
  });
}

export function createAuth({ config, database }: AuthDependencies) {
  let deliveryFailure: unknown;
  const auth = betterAuth({
    baseURL: config.appUrl,
    database: drizzleAdapter(database, {
      provider: "sqlite",
      schema,
    }),
    secret: config.authSecret,
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
    },
    advanced: {
      ipAddress: {
        ipAddressHeaders: ["cf-connecting-ip"],
      },
      useSecureCookies: config.appUrl.startsWith("https://"),
    },
    trustedOrigins: [new URL(config.appUrl).origin],
    rateLimit: {
      customRules: {
        "/get-session": false,
        // Better Auth can only count by network. hooks.before counts these two
        // by network and by recipient, so counting here too would refuse
        // distinct people who share an address.
        "/email-otp/send-verification-otp": false,
        "/sign-in/email-otp": false,
      },
      enabled: true,
      max: 10,
      storage: "database",
      window: 60,
    },
    hooks: { before: limitAuthentication({ config, database }) },
    plugins: [
      emailOTP({
        allowedAttempts: 5,
        expiresIn: 300,
        storeOTP: "hashed",
        async sendVerificationOTP({ email, otp, type }) {
          try {
            await sendAuthenticationCode(config, { email, otp, type });
          } catch (error: unknown) {
            deliveryFailure = error;
            await database
              .delete(verification)
              .where(
                eq(
                  verification.identifier,
                  `${type}-otp-${normalizeEmail(email)}`,
                ),
              );
          }
        },
      }),
    ],
  });

  return {
    ...auth,
    async handler(request: Request): Promise<Response> {
      deliveryFailure = undefined;
      const response = await auth.handler(request);
      if (!deliveryFailure) return response;

      reportOperationalFailure(
        "authentication_code_delivery_failed",
        {},
        deliveryFailure,
      );
      return Response.json(
        {
          code: "EMAIL_DELIVERY_FAILED",
          message: "The code could not be sent.",
        },
        { status: 502 },
      );
    },
  };
}

export function getCapturedAuthenticationCode(
  config: AppConfig,
  email: string,
): string | undefined {
  if (config.email.type !== "capture") {
    return undefined;
  }

  return capturedCodes.get(normalizeEmail(email));
}

async function sendAuthenticationCode(
  config: AppConfig,
  message: { email: string; otp: string; type: string },
): Promise<void> {
  if (config.email.type === "capture") {
    capturedCodes.set(normalizeEmail(message.email), message.otp);
    return;
  }

  await sendConfiguredEmail(config, {
    idempotencyKey: `authentication:${message.email}:${message.otp}`,
    to: message.email,
    subject: "Your OpenBoard sign-in code",
    text: `Your OpenBoard sign-in code is ${message.otp}. It expires in five minutes.`,
  });
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export type Auth = ReturnType<typeof createAuth>;
