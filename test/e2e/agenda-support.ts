import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
  type Response,
} from "@playwright/test";
import { z } from "zod";

import { stateFolder } from "./state-folder";
import {
  mutate,
  query,
  reviewVersions,
  signIn,
  signedInUserId,
} from "./support";

/** The event ends on the night Bucharest repeats 03:00 to 04:00. */
export const day = "2028-10-28";
export const lastDay = "2028-10-29";
type Item = Record<string, unknown> & { id: string; revision: number };

const publicScheduleSchema = z.object({
  revision: z.number(),
  rooms: z.array(z.object({ id: z.string(), name: z.string() })),
  items: z.array(
    z.object({
      title: z.string(),
      roomId: z.string().nullable(),
      startsAt: z.string(),
    }),
  ),
});
const unplacedSchema = z.object({
  rooms: z.array(z.object({ id: z.string() })),
  unplacedProgramItems: z.array(z.object({ id: z.string() })),
});

export async function twoEvents(page: Page): Promise<[string, string]> {
  const suffix = crypto.randomUUID().slice(0, 8);
  await page.goto("/");
  await signIn(page, `agenda-edits-${suffix}@example.com`, "Open my board");
  const slugs: string[] = [];
  for (const name of ["Cliff", "Bay"]) {
    const slug = `${name.toLowerCase()}-${suffix}`;
    await mutate(page.request, "events.create", {
      name: `${name} conference`,
      slug,
      startsOn: day,
      endsOn: lastDay,
      timezone: "Europe/Bucharest",
    });
    await mutate(page.request, "rooms.create", { slug, name: "Hall" });
    await mutate(page.request, "agendas.placeService", {
      slug,
      title: `${name} opening`,
      scope: { type: "event" },
      startsAtLocal: `${day}T09:00`,
      endsAtLocal: `${day}T10:00`,
    });
    await publishStored(page, slug);
    slugs.push(slug);
  }
  // The loop above adds one address for each of the two names.
  return slugs as [string, string];
}

export async function openAgenda(page: Page, slug: string) {
  await page.goto(`/events/${slug}/agenda`);
  await expect(
    page.getByRole("heading", { name: "Shape the event." }),
  ).toBeVisible();
}

export async function switchEvent(page: Page, slug: string, area?: string) {
  await page.getByLabel("Switch active event").selectOption(slug);
  await expect(page).toHaveURL(
    new RegExp(`/events/${slug}${area ? `/${area}` : ""}`),
  );
}

export async function addServiceBlock(page: Page) {
  await page.getByRole("button", { name: /New service block/ }).press("Enter");
  await expect(page.getByText("Service block added")).toBeVisible();
}

export function inspector(page: Page): Locator {
  return page.locator(".agenda-inspector");
}

export function title(page: Page): Locator {
  return inspector(page).getByLabel("Title");
}

export function undoButton(page: Page): Locator {
  return page.getByRole("button", { name: "Undo" });
}

export function retryButton(page: Page): Locator {
  return inspector(page).getByRole("button", { name: "Retry" });
}

export function publishButton(page: Page): Locator {
  return page.getByRole("button", { name: "Publish agenda" });
}

export async function openCard(page: Page, name: string) {
  await page.locator(".agenda-calendar-card", { hasText: name }).click();
  await expect(inspector(page)).toBeVisible();
}

export async function dragCard(page: Page, name: string, distance: number) {
  const card = page.locator(".agenda-calendar-card", { hasText: name });
  await card.scrollIntoViewIfNeeded();
  const box = await card.boundingBox();
  if (!box) throw new Error(`${name} is not on the calendar.`);
  await page.mouse.move(box.x + box.width / 2, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + 10 + distance, {
    steps: 10,
  });
  await page.mouse.up();
}

/** One request can carry several procedures, in any place of its address. */
export function requestsOf(procedure: string) {
  return new RegExp(`/api/trpc/[^?]*${procedure}\\b`);
}

/** Holds one kind of request, or only its answer once the server has stored it, until `now` is called. */
export async function hold(
  page: Page,
  procedure: string,
  held: "request" | "answer" = "request",
) {
  let now = () => {};
  let begin = () => {};
  const gate = new Promise<void>((resolve) => (now = resolve));
  const started = new Promise<void>((resolve) => (begin = resolve));
  await page.route(requestsOf(procedure), async (route) => {
    const response = held === "answer" ? await route.fetch() : undefined;
    begin();
    await gate;
    await (response ? route.fulfill({ response }) : route.continue());
  });
  return { now: () => now(), started };
}

/**
 * Resolves once the page's first read of its working agenda after the next answer to one kind of request
 * has succeeded and arrived whole. A read started before that answer may hold the version from before.
 */
export async function reloadAfter(page: Page, procedure: string) {
  let answered = false;
  const onResponse = (response: Response) => {
    if (requestsOf(procedure).test(response.url())) answered = true;
  };
  page.on("response", onResponse);
  try {
    const reload = await page.waitForEvent(
      "request",
      (request) =>
        answered && requestsOf("agendas.working").test(request.url()),
    );
    const response = await reload.response();
    expect(response?.ok(), "The page's reload of the agenda failed.").toBe(
      true,
    );
    await response?.finished();
  } finally {
    page.off("response", onResponse);
  }
}

/** Lets the next request of one kind reach the server, then drops its answer. */
export async function loseAnswer(page: Page, procedure: string) {
  await page.route(
    requestsOf(procedure),
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
}

export async function items(page: Page, slug: string): Promise<Item[]> {
  const agenda = await query(page.request, "agendas.working", { slug });
  // `Item` names only fields the working agenda query always returns.
  return agenda.items as Item[];
}

export async function onlyItem(page: Page, slug: string): Promise<Item> {
  const [item] = await items(page, slug);
  if (!item) throw new Error("The agenda is empty.");
  return item;
}

export async function titles(page: Page, slug: string) {
  return (await items(page, slug)).map((item) => item.serviceTitle).sort();
}

export async function publicSchedule(page: Page, slug: string) {
  // The public JSON is the published output itself, read without the editor's cache.
  const response = await page.request.get(`/api/v1/events/${slug}/schedule`);
  return publicScheduleSchema.parse(await response.json());
}

export async function publishedTitles(page: Page, slug: string) {
  return (await publicSchedule(page, slug)).items.map((item) => item.title);
}

export async function publishedRevision(page: Page, slug: string) {
  return (await publicSchedule(page, slug)).revision;
}

/** The working and published agenda of an event, to show that an action elsewhere left both alone. */
export async function storedAgenda(page: Page, slug: string) {
  return {
    working: await query(page.request, "agendas.working", { slug }),
    published: await publicSchedule(page, slug),
  };
}

/** A second organizer of the event, signed in to a browser of their own. */
export async function secondOrganizer(page: Page, slug: string) {
  const context = await page
    .context()
    .browser()
    ?.newContext({
      baseURL: new URL(page.url()).origin,
    });
  if (!context) throw new Error("The browser is closed.");
  const other = await context.newPage();
  const email = `second-organizer-${crypto.randomUUID()}@example.com`;
  await other.goto("/");
  await signIn(other, email, "Open my board");
  await mutate(page.request, "eventTeam.invite", {
    slug,
    email,
    role: "organizer",
  });
  const answer = await page.request.get(
    `/api/dev/invitation-secret?email=${encodeURIComponent(email)}`,
  );
  const { secret } = z
    .object({ secret: z.string() })
    .parse(await answer.json());
  await other.goto(`/invitations/${secret}`);
  await other.getByRole("button", { name: /Accept/ }).click();
  await expect(other).toHaveURL(new RegExp(`/events/${slug}$`));
  return { email, page: other };
}

/** Accepts a session through the real call for papers, so its speaker receives calendar updates. */
export async function acceptedSession(
  page: Page,
  speaker: { email: string; page: Page },
  slug: string,
  sessionTitle: string,
) {
  const track = await mutate(page.request, "tracks.create", {
    slug,
    name: "Systems",
  });
  const { id, name, deadline, formats, customFields } = await mutate(
    page.request,
    "cfps.createDraft",
    {
      slug,
      name: "Agenda CFP",
      deadline: "2028-05-01T00:00:00Z",
      formats: ["Talk"],
      customFields: [],
    },
  );
  await mutate(page.request, "cfps.open", {
    slug,
    cfpId: id,
    expectedDeadline: deadline,
    name,
    deadline,
    formats,
    customFields,
  });
  const submission = await mutate(speaker.page.request, "submissions.submit", {
    slug,
    cfpId: id,
    clientDraftId: crypto.randomUUID(),
    draftOwnerUserId: await signedInUserId(speaker.page.request),
    title: sessionTitle,
    abstract: "A session with a speaker who receives calendar updates.",
    format: "Talk",
    trackId: track.id,
    proposedSpeakers: [{ name: "Cliff Speaker", email: speaker.email }],
    customAnswers: {},
  });
  await mutate(page.request, "reviews.openRound", { slug });
  await mutate(page.request, "reviews.closeRound", {
    slug,
    allowMissingReviews: true,
  });
  await queueAcceptance(page.request, slug, submission.id);
  await mutate(page.request, "decisions.publish", {
    slug,
    selections: [
      {
        submissionId: submission.id,
        expectedStatus: "accept_queued",
        ...(await reviewVersions(page.request, slug, submission.id)),
      },
    ],
  });
  return placeSession(page, slug);
}

export async function queueAcceptance(
  request: APIRequestContext,
  slug: string,
  submissionId: unknown,
) {
  await mutate(request, "decisions.queue", {
    slug,
    submissionId,
    status: "accept_queued",
    ...(await reviewVersions(request, slug, submissionId)),
  });
}

/** Places the first unplaced session. */
export async function placeSession(page: Page, slug: string) {
  const { rooms, unplacedProgramItems } = unplacedSchema.parse(
    await query(page.request, "agendas.working", { slug }),
  );
  return mutate(page.request, "agendas.placeProgram", {
    slug,
    programItemId: unplacedProgramItems[0]?.id,
    roomId: rooms[0]?.id,
    startsAtLocal: `${day}T11:00`,
    endsAtLocal: `${day}T12:00`,
  });
}

export async function publishStored(page: Page, slug: string) {
  const { revision } = await query(page.request, "agendas.working", { slug });
  await mutate(page.request, "agendas.publish", {
    slug,
    expectedRevision: revision,
  });
}

export async function changeElsewhere(
  other: Page,
  slug: string,
  change: { title?: string; start?: string },
) {
  const item = await onlyItem(other, slug);
  await mutate(other.request, "agendas.updateService", {
    slug,
    agendaItemId: item.id,
    expectedRevision: item.revision,
    title: change.title ?? item.serviceTitle,
    scope: { type: "event" },
    startsAtLocal: change.start ? `${day}T${change.start}` : item.startsAtLocal,
    endsAtLocal: item.endsAtLocal,
  });
}

export async function moveElsewhere(
  other: Page,
  slug: string,
  start: string,
  end: string,
) {
  const item = await onlyItem(other, slug);
  await mutate(other.request, "agendas.move", {
    slug,
    agendaItemId: item.id,
    expectedRevision: item.revision,
    roomId: null,
    startsAtLocal: `${day}T${start}`,
    endsAtLocal: `${day}T${end}`,
  });
}

/** Reads or changes the disposable local database, for rows that no page shows or can still save. */
export async function runSql(command: string) {
  const { stdout } = await promisify(execFile)("pnpm", [
    ..."exec wrangler d1 execute openboard-e2e --local".split(" "),
    "--persist-to",
    stateFolder(),
    ..."--config wrangler.e2e.jsonc --json".split(" "),
    "--command",
    command,
  ]);
  return z
    .array(z.object({ results: z.array(z.record(z.string(), z.unknown())) }))
    .parse(JSON.parse(stdout))
    .flatMap(({ results }) => results);
}
