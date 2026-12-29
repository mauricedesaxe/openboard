import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, vi } from "vitest";
import { z } from "zod";

import type {
  WorkingAgenda,
  WorkingItem,
} from "../src/client/agenda-calendar-model";
import { AgendaEditor } from "../src/client/agenda-editor";
import { AgendaEventWrites } from "../src/client/agenda-event-writes";
import { publishedScheduleSchema } from "../src/shared/published-schedule";

import { seedAcceptedSession } from "./agenda-fixtures";
import {
  callTrpc,
  changeAgendaItem,
  getResult,
  signIn,
  type TrpcResponse,
} from "./support";

type EventName = "Cliff" | "Bay";
type Answer = "accept" | "fail" | "lose";
export type Action =
  | "type"
  | "wait"
  | "add"
  | "delete"
  | "cancel"
  | "return"
  | "undo"
  | "switch"
  | "publish"
  | "retry"
  | "retry return"
  | "place"
  | "discard"
  | "read again"
  | "colleague moves the session"
  | "colleague returns the session"
  | "colleague places and returns the session"
  | "colleague deletes the block"
  | `${Answer} ${EventName}`;
export type Agenda = {
  blocks: string[];
  session: { canceled: boolean; start: string } | undefined;
};
type Request = { event: EventName; answer: (answer: Answer) => Promise<void> };

export const day = "2028-08-10";
/** One organizer at the real editor. Every request to the real server waits for its answer in the order. */
export class Organizer {
  private shown: EventName = "Cliff";
  private editor: AgendaEditor | undefined;
  private leave: () => void = () => undefined;
  private requests: Request[] = [];
  private dragged: string | undefined;
  private queryClient = new QueryClient();
  private writes = {
    Cliff: new AgendaEventWrites(),
    Bay: new AgendaEventWrites(),
  };

  private constructor(
    private readonly cookie: string,
    private readonly slugs: Record<EventName, string>,
  ) {}

  static async open(index: number): Promise<Organizer> {
    const { cookie, userId } = await signIn(
      `agenda-order-${index}@example.com`,
      // Sign-ins are limited per address, so every order has its own.
      `198.51.100.${index + 1}`,
    );
    const slugs = {
      Cliff: `agenda-order-cliff-${index}`,
      Bay: `agenda-order-bay-${index}`,
    };
    for (const slug of Object.values(slugs)) {
      const make = (procedure: string, input: object) =>
        succeed(procedure, { slug, ...input }, cookie);
      await make("events.create", {
        name: slug,
        startsOn: day,
        endsOn: day,
        timezone: "UTC",
      });
      const { id: roomId } = z
        .object({ id: z.string() })
        .parse(await make("rooms.create", { name: "Main hall" }));
      await make("agendas.placeService", {
        title: "Opening",
        scope: { type: "event" },
        ...hours("09:00", "10:00"),
      });
      await make("agendas.placeProgram", {
        programItemId: await seedAcceptedSession(
          { slug, cookie, userId },
          "Talk",
        ),
        roomId,
        ...hours("11:00", "12:00"),
      });
      const { revision } = z
        .object({ revision: z.number() })
        .parse(await read("agendas.working", slug, cookie));
      await make("agendas.publish", { expectedRevision: revision });
    }
    const organizer = new Organizer(cookie, slugs);
    await organizer.show();
    return organizer;
  }

  async act(action: Action) {
    const [verb = "", target] = action.split(" ");
    const step = this.steps[verb];
    await (step ? step(target) : this.answer(action));
    await this.settle();
  }

  private readonly steps: Partial<
    Record<string, (target?: string) => void | Promise<void>>
  > = {
    type: () => this.type(),
    wait: () => vi.waitFor(() => expect(this.unanswered()).toBeGreaterThan(0)),
    add: () => {
      void this.editor?.placeService({
        title: "Lunch",
        scope: { type: "event" },
        ...hours("13:00", "14:00"),
      });
    },
    delete: () => {
      void this.editor?.remove({ item: this.item("service") });
    },
    cancel: () => {
      void this.editor?.setCanceled({ item: this.item("program") }, true);
    },
    return: () => {
      void this.editor?.remove({ item: this.item("program") });
    },
    undo: () => {
      expect(this.editor?.getState().undo).toBeDefined();
      void this.editor?.undo();
    },
    switch: async () => {
      this.leave();
      this.shown = this.shown === "Cliff" ? "Bay" : "Cliff";
      await this.show();
    },
    publish: () => {
      void this.editor?.publish();
    },
    retry: (target) => this.retry(target === "return" ? ":remove" : ""),
    place: () => {
      // A second drop can carry a session that left the unplaced list since.
      this.dragged ??= this.agenda().unplacedProgramItems[0]?.id;
      if (!this.dragged) throw new Error("No session is unplaced.");
      void this.editor?.placeSession({
        programItemId: this.dragged,
        roomId: this.agenda().rooms[0]?.id ?? null,
        ...hours("11:00", "12:00"),
      });
    },
    read: () => this.queryClient.invalidateQueries({ queryKey: [this.shown] }),
    colleague: async (change) => {
      await this.colleague(change);
    },
  };

  /** Renames the opening, or types its first name back. */
  private type() {
    const block = this.item("service");
    const [draft] = this.editor?.draftStatuses() ?? [];
    const words = draft?.draft.fields.title ?? block.serviceTitle;
    this.editor?.edit(block, {
      title: words === "Opening" ? "Renamed" : "Opening",
    });
  }

  private async colleague(change?: string) {
    const act = (procedure: string, item: WorkingItem, detail = {}) =>
      changeAgendaItem(
        `agendas.${procedure}`,
        { slug: this.slugs.Cliff, agendaItemId: item.id, ...detail },
        this.cookie,
      );
    if (change === "deletes") return act("removeService", this.lunch());
    if (change === "places") {
      const { rooms } = this.agenda();
      const placed = agendaItemSchema.parse(
        await succeed(
          "agendas.placeProgram",
          {
            slug: this.slugs.Cliff,
            programItemId: this.dragged,
            roomId: rooms[0]?.id,
            ...hours("15:00", "16:00"),
          },
          this.cookie,
        ),
      );
      return succeed(
        "agendas.unplaceProgram",
        {
          slug: this.slugs.Cliff,
          agendaItemId: placed.id,
          expectedRevision: placed.revision,
        },
        this.cookie,
      );
    }
    const session = this.item("program");
    if (change === "returns") return act("unplaceProgram", session);
    return act("move", session, {
      roomId: session.roomId,
      ...hours("15:00", "16:00"),
    });
  }

  private lunch() {
    const block = this.agenda().items.find(
      ({ serviceTitle }) => serviceTitle === "Lunch",
    );
    if (!block) throw new Error("The agenda shows no Lunch.");
    return block;
  }

  private retry(kind: string) {
    const { failures } = this.writes[this.shown].getState();
    const failure = failures.find(({ key }) => key.endsWith(kind));
    if (!failure?.retry) throw new Error("Nothing to retry.");
    failure.retry();
  }

  async stored(event: EventName): Promise<Agenda> {
    const { items } = await this.working(event);
    const session = items.find(({ kind }) => kind === "program");
    return {
      blocks: items
        .flatMap(({ kind, serviceTitle }) =>
          kind === "service" ? [serviceTitle ?? ""] : [],
        )
        .sort(),
      session: session && {
        canceled: session.canceled,
        start: session.startsAtLocal,
      },
    };
  }

  async published(event: EventName) {
    const schedule = publishedScheduleSchema.parse(
      await read("agendas.published", this.slugs[event]),
    );
    return {
      titles: schedule.items.map(({ title }) => title).sort(),
      revision: schedule.revision,
    };
  }

  failures(event: EventName) {
    return this.writes[event].getState().failures;
  }

  unanswered(): number {
    return this.requests.length;
  }

  private async answer(action: Action) {
    const answer = answers.find((known) => action.startsWith(known));
    const event = eventNames.find((known) => action.endsWith(known));
    if (!answer || !event) throw new Error(`Unknown action: ${action}`);
    const request = this.requests.find((sent) => sent.event === event);
    if (!request) throw new Error(`No request of ${event} waits.`);
    this.requests = this.requests.filter((sent) => sent !== request);
    await request.answer(answer);
  }

  /** Every write either waits for its answer or is done, and the shown agenda is read again. */
  private async settle() {
    await vi.waitFor(() => {
      const waiting = eventNames.filter((event) =>
        this.requests.some((request) => request.event === event),
      );
      for (const event of eventNames) {
        expect(
          waiting.includes(event) || this.writes[event].isIdle(),
          event,
        ).toBe(true);
      }
      expect(this.queryClient.isFetching()).toBe(0);
    });
  }

  private item(kind: "program" | "service") {
    const item = this.agenda().items.find(
      (candidate) => candidate.kind === kind,
    );
    if (!item) throw new Error(`The agenda shows no ${kind} item.`);
    return item;
  }

  private agenda() {
    const agenda = this.queryClient.getQueryData<WorkingAgenda>([this.shown]);
    if (!agenda) throw new Error("The agenda is not loaded.");
    return agenda;
  }

  private async working(event: EventName): Promise<WorkingAgenda> {
    // The editor reads this same answer in the browser, typed by the router.
    return (await read(
      "agendas.working",
      this.slugs[event],
      this.cookie,
    )) as WorkingAgenda;
  }

  private async show() {
    const event = this.shown;
    const writes = this.writes[event];
    const query = new QueryObserver(this.queryClient, {
      queryKey: [event],
      queryFn: () => this.working(event),
      retry: false,
    });
    const stopQuery = query.subscribe(() => undefined);
    await vi.waitFor(() =>
      expect(query.getCurrentResult().isSuccess).toBe(true),
    );
    const editor = new AgendaEditor({
      slug: this.slugs[event],
      agendas: this.agendas(event),
      queryClient: this.queryClient,
      workingKey: [event],
      writes,
      onPublished: () => undefined,
    });
    let open: string | null = null;
    const detach = editor.attach({
      openItem: (itemId) => (open = itemId),
      openItemId: () => open,
    });
    this.editor = editor;
    this.leave = () => {
      detach();
      stopQuery();
    };
  }

  /** Stands in for the network only: a request reaches the real server when its answer is given. */
  private agendas(event: EventName) {
    const send = (procedure: string) => ({
      mutate: (input: unknown) =>
        new Promise((resolve, reject) => {
          const answer = async (kind: Answer) => {
            const reply =
              kind === "fail"
                ? undefined
                : await callTrpc(`agendas.${procedure}`, input, this.cookie);
            if (!reply || kind === "lose") {
              reject(new Error("Failed to fetch"));
            } else if ("error" in reply.body) {
              reject(refusal(reply.status, reply.body));
            } else resolve(reply.body.result.data);
          };
          this.requests.push({ event, answer });
        }),
    });
    // Every property is a procedure of the real router, so the server checks each name and input.
    return new Proxy(
      {},
      { get: (_, procedure) => send(String(procedure)) },
    ) as ConstructorParameters<typeof AgendaEditor>[0]["agendas"];
  }
}

const agendaItemSchema = z.object({ id: z.string(), revision: z.number() });
const eventNames: EventName[] = ["Cliff", "Bay"];
const answers: Answer[] = ["accept", "fail", "lose"];

function hours(start: string, end: string) {
  return { startsAtLocal: `${day}T${start}`, endsAtLocal: `${day}T${end}` };
}

function refusal(httpStatus: number, body: TrpcResponse) {
  const message = "error" in body ? body.error.message : "";
  return Object.assign(new Error(message), { data: { httpStatus } });
}

async function succeed(procedure: string, input: unknown, cookie: string) {
  return getResult(
    (await callTrpc(procedure, input, cookie)).body,
    z.unknown(),
  );
}

async function read(procedure: string, slug: string, cookie?: string) {
  const { body } = await callTrpc(procedure, { slug }, cookie, "query");
  return getResult(body, z.unknown());
}
