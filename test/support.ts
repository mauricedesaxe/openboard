import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";
import { z } from "zod";

import type { Environment } from "../src/server/environment";
import handler from "../src/worker";

export const testEnvironment = env as unknown as {
  DB: D1Database;
  FILES: R2Bucket;
};

const worker = exports as unknown as {
  default: { fetch(request: Request): Promise<Response> };
};

const userIdByCookie = new Map<string, string>();
const draftWriteProcedures = ["submissions.submit", "submissions.uploadFile"];

const trpcResponseSchema = z.union([
  z.object({ result: z.object({ data: z.unknown() }) }),
  z
    .object({
      error: z.union([
        z.object({
          json: z.object({
            message: z.string(),
            data: z.object({ code: z.string(), httpStatus: z.number() }),
          }),
        }),
        z.object({
          message: z.string(),
          data: z.object({ code: z.string(), httpStatus: z.number() }),
        }),
      ]),
    })
    .transform(({ error }) => ({
      error: "json" in error ? error.json : error,
    })),
]);

export type TrpcResponse = z.infer<typeof trpcResponseSchema>;

export async function signIn(
  email: string,
  ipAddress = testIpAddress(email),
): Promise<{ cookie: string; userId: string }> {
  const authHeaders = {
    "CF-Connecting-IP": ipAddress,
    "Content-Type": "application/json",
  };
  const requestCode = await workerFetch(
    "/api/auth/email-otp/send-verification-otp",
    {
      method: "POST",
      body: JSON.stringify({ email, type: "sign-in" }),
      headers: authHeaders,
    },
  );
  expect(requestCode.status).toBe(200);

  const captured = await workerFetch(
    `/api/dev/auth-code?email=${encodeURIComponent(email)}`,
  );
  expect(captured.status).toBe(200);
  const { code } = z.object({ code: z.string() }).parse(await captured.json());

  const verify = await workerFetch("/api/auth/sign-in/email-otp", {
    method: "POST",
    body: JSON.stringify({ email, otp: code }),
    headers: authHeaders,
  });
  expect(verify.status).toBe(200);

  const setCookie = verify.headers.get("set-cookie");
  expect(setCookie).toBeTruthy();
  expect(setCookie).toMatch(/;\s*HttpOnly/i);
  expect(setCookie).toMatch(/;\s*SameSite=Lax/i);
  expect(setCookie).toMatch(/;\s*Secure/i);
  const cookie = setCookie?.split(";", 1)[0] ?? "";
  const user = await testEnvironment.DB.prepare(
    "SELECT id FROM user WHERE email = ?",
  )
    .bind(email)
    .first<{ id: string }>();
  expect(user).toBeTruthy();

  const reusedCode = await workerFetch("/api/auth/sign-in/email-otp", {
    method: "POST",
    body: JSON.stringify({ email, otp: code }),
    headers: authHeaders,
  });
  expect(reusedCode.status).toBe(400);

  const userId = user?.id ?? "";
  userIdByCookie.set(cookie, userId);
  return { cookie, userId };
}

function testIpAddress(email: string): string {
  const suffix =
    ([...email].reduce((sum, character) => sum + character.charCodeAt(0), 0) %
      200) +
    20;
  return `192.0.2.${suffix}`;
}

export async function callTrpc(
  procedure: string,
  input: unknown,
  cookie?: string,
  type: "mutation" | "query" = "mutation",
  requestHeaders?: HeadersInit,
): Promise<{ status: number; body: TrpcResponse }> {
  const headers = new Headers(requestHeaders);
  headers.set("Content-Type", "application/json");
  if (cookie) headers.set("Cookie", cookie);

  const path =
    type === "query"
      ? input === undefined
        ? `/api/trpc/${procedure}`
        : `/api/trpc/${procedure}?input=${encodeURIComponent(JSON.stringify(input))}`
      : `/api/trpc/${procedure}`;
  const response = await handlerFetch(
    path,
    type === "query"
      ? { method: "GET", headers }
      : {
          method: "POST",
          headers,
          body: JSON.stringify(
            cookie &&
              draftWriteProcedures.includes(procedure) &&
              typeof input === "object"
              ? { draftOwnerUserId: userIdByCookie.get(cookie), ...input }
              : input,
          ),
        },
  );

  return {
    status: response.status,
    body: trpcResponseSchema.parse(await response.json()),
  };
}

export function getResult<T>(response: TrpcResponse, schema: z.ZodType<T>): T {
  if ("error" in response) {
    throw new Error(response.error.message);
  }

  return schema.parse(response.result.data);
}

const itemVersionsSchema = z.object({
  items: z.array(z.object({ id: z.string(), revision: z.number() })),
});

/** Changes an agenda item from the version stored now, as an organizer looking at it would. */
export async function changeAgendaItem(
  procedure: string,
  input: { slug: string; agendaItemId: string; [detail: string]: unknown },
  cookie: string,
): Promise<void> {
  const working = await callTrpc(
    "agendas.working",
    { slug: input.slug },
    cookie,
    "query",
  );
  const item = getResult(working.body, itemVersionsSchema).items.find(
    ({ id }) => id === input.agendaItemId,
  );
  const changed = await callTrpc(
    procedure,
    { ...input, expectedRevision: item?.revision },
    cookie,
  );
  if (changed.status !== 200) {
    throw new Error(`${procedure} answered ${changed.status}.`);
  }
}

/**
 * Calls the handler without the test pool's service entry, where each request in
 * a file takes longer than the one before, until long files time out. That entry
 * also decodes compressed answers, so requests for files and feeds still use it.
 */
async function handlerFetch(
  path: string,
  init: RequestInit,
): Promise<Response> {
  const context = createExecutionContext();
  const response = await handler.fetch(
    // Only an arriving request has Cloudflare's connection details, which OpenBoard never reads.
    new Request(`https://localhost${path}`, init) as Parameters<
      typeof handler.fetch
    >[0],
    // wrangler.test.jsonc gives the tests the worker's own bindings.
    env as unknown as Environment,
    context,
  );
  await waitOnExecutionContext(context);
  return response;
}

export function workerFetch(
  path: string,
  init?: RequestInit,
): Promise<Response> {
  return worker.default.fetch(new Request(`https://localhost${path}`, init));
}

export async function createEvent(cookie: string, slug: string) {
  const response = await callTrpc(
    "events.create",
    {
      name: slug.replaceAll("-", " "),
      slug,
      startsOn: "2027-10-01",
      endsOn: "2027-10-03",
      timezone: "UTC",
    },
    cookie,
  );
  expect(response.status).toBe(200);
}

export async function eventId(slug: string) {
  const event = await testEnvironment.DB.prepare(
    "SELECT id FROM events WHERE slug = ?",
  )
    .bind(slug)
    .first<{ id: string }>();
  expect(event).toBeTruthy();
  return event?.id ?? "";
}
