import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import type { WorkingAgenda } from "../src/client/agenda-calendar-model";
import { unsavedGroups } from "../src/client/agenda-draft";
import { AgendaEditor } from "../src/client/agenda-editor";
import { AgendaEventWrites } from "../src/client/agenda-event-writes";

// Intent: the agenda QA repairs (C06, C07, H16) as two rules, for every order of actions:
// an edit reaches only the event it was made in, and a publication contains every edit made
// there before the click or a newer one, and does not happen while one of them is unsaved.

type StoredEvent = {
  revision: number;
  itemRevision: number;
  now: Content;
  published?: Content;
};
type EventName = "Cliff" | "Bay";
type Content = { title: string; start: string };
type Answer = "accept" | "fail" | "lose";
type Request = { event: EventName; answer: (answer: Answer) => void };
type Action =
  | "type"
  | "drag"
  | "wait"
  | "switch"
  | "publish"
  | "retry"
  | "discard"
  | `${Answer} ${EventName}`;

const itemId = "00000000-0000-4000-8000-000000000001";
const eventNames: EventName[] = ["Cliff", "Bay"];
const longest = 6;

beforeAll(() => {
  // The editor uses only the window's timers.
  vi.stubGlobal("window", globalThis);
  vi.useFakeTimers();
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("two events edited in every order", () => {
  test(`publishes complete edits only, in every order of up to ${longest} actions`, async () => {
    let orders = 0;
    let publications = 0;
    const unexplored: Action[][] = [[]];
    for (;;) {
      const order = unexplored.pop();
      if (!order) break;
      const board = new Board();
      for (const action of order) await board.act(action);
      if (order.length < longest) {
        unexplored.push(...board.available().map((next) => [...order, next]));
      }
      await board.expectNothingLost();
      orders += 1;
      publications += board.publications;
    }
    expect(orders).toBeGreaterThan(5_000);
    expect(publications).toBeGreaterThan(1_000);
  }, 300_000);

  test("a publication waits for a save from the previous visit", async () => {
    const board = new Board();
    for (const action of ["type", "switch", "switch"] as const) {
      await board.act(action);
    }
    expect(board.available()).not.toContain("publish");
    await board.act("accept Cliff");
    await board.act("publish");
    await board.act("accept Cliff");
    expect(board.server.Cliff.published?.title).toBe("Cliff renamed");
  });

  test("a failed drag blocks publication until it is discarded", async () => {
    const board = new Board();
    for (const action of ["drag", "fail Cliff", "publish"] as const) {
      await board.act(action);
    }
    expect(board.editor?.getState().publishNotice).toContain(
      "Retry or discard it first",
    );
    await board.act("discard");
    await board.act("publish");
    await board.act("accept Cliff");
    expect(board.server.Cliff.published?.start).toBe("09:00");
  });

  test("a drag replaces typed times only once it is accepted", async () => {
    for (const { answer, typedDuring, ends } of [
      { answer: "accept Cliff", typedDuring: undefined, ends: "10:00" },
      { answer: "accept Cliff", typedDuring: "11:30", ends: "11:30" },
      { answer: "fail Cliff", typedDuring: undefined, ends: "11:00" },
    ] as const) {
      const board = new Board();
      board.typeEnd("11:00");
      await board.act("drag");
      if (typedDuring) board.typeEnd(typedDuring);
      await board.act(answer);
      expect(board.shownEnd(), `${answer} ${typedDuring}`).toBe(
        `2028-08-10T${ends}`,
      );
    }
  });
});

/** The two events' server, the person's intent, and the editor of the displayed event. */
class Board {
  publications = 0;
  server = { Cliff: storedEvent("Cliff"), Bay: storedEvent("Bay") };
  /** Missing while the shown event still saves changes from an earlier visit. */
  editor: AgendaEditor | undefined;
  private shown: EventName = "Cliff";
  private intent = { Cliff: content("Cliff"), Bay: content("Bay") };
  private requests: Request[] = [];
  /** For each unfinished Publish click, the edits as they were then and after each later change. */
  private clicks: Record<EventName, Content[][]> = { Cliff: [], Bay: [] };
  private order: Action[] = [];
  private broken: unknown[] = [];
  private edited = false;
  private drags = 0;
  private leave: () => void = () => undefined;
  private queryClient = new QueryClient();
  private writes = {
    Cliff: new AgendaEventWrites(),
    Bay: new AgendaEventWrites(),
  };

  constructor() {
    this.open();
  }

  available(): Action[] {
    const actions: Action[] = ["switch"];
    if (this.editor) actions.push("type", "drag", "publish");
    if (this.edited) actions.push("wait");
    const [failure] = this.writes[this.shown].getState().failures;
    if (this.editor && failure?.retry) actions.push("retry");
    if (this.editor && failure) actions.push("discard");
    for (const { event } of this.requests) {
      actions.push(`accept ${event}`, `fail ${event}`, `lose ${event}`);
    }
    return actions;
  }

  async act(action: Action) {
    this.order.push(action);
    const intent = this.intent[this.shown];
    const stored = this.server[this.shown];
    const [failure] = this.writes[this.shown].getState().failures;
    switch (action) {
      case "type":
        // Edits start from the words on screen, and every second one types the original back.
        intent.title =
          this.shownTitle() === `${this.shown} opening`
            ? `${this.shown} renamed`
            : `${this.shown} opening`;
        this.editor?.edit(this.item(), { title: intent.title });
        this.edited = true;
        break;
      case "drag":
        // Every drag goes to a time of its own, so an older time coming back is seen.
        this.drags += 1;
        intent.start = `0${9 - this.drags}:00`;
        this.editor?.drag(this.item(), times(intent.start), () => undefined);
        break;
      case "wait":
        await vi.advanceTimersByTimeAsync(300);
        this.edited = false;
        break;
      case "switch":
        this.leave();
        this.shown = this.shown === "Cliff" ? "Bay" : "Cliff";
        this.edited = false;
        this.open();
        break;
      case "publish":
        this.publish();
        break;
      case "retry":
        failure?.retry?.();
        break;
      case "discard":
        if (!failure) throw new Error("Nothing to discard.");
        this.writes[this.shown].resolveFailure(failure.key);
        // Words typed after the failed change stay in the open editor.
        if (failure.key.endsWith(":move")) intent.start = stored.now.start;
        else intent.title = this.unsavedTitle() ?? stored.now.title;
        break;
      default:
        this.answer(action);
    }
    for (const edits of this.clicks[this.shown]) edits.push({ ...intent });
    await vi.advanceTimersByTimeAsync(0);
    if (!this.editor) this.open();
  }

  private publish() {
    const event = this.shown;
    const intended = [{ ...this.intent[event] }];
    this.clicks[event].push(intended);
    void this.editor?.publish().finally(() => {
      this.clicks[event] = this.clicks[event].filter(
        (click) => click !== intended,
      );
    });
  }

  /** After every save is answered, unsaved work is either stored or still shown as unsaved. */
  async expectNothingLost() {
    const order = this.order.join(", ");
    for (let round = 0; round < 20; round += 1) {
      await this.act("wait");
      const [request] = this.requests;
      if (!request) break;
      await this.act(`accept ${request.event}`);
    }
    if (this.broken.length > 0) throw this.broken[0];
    expect(this.requests, `${order}: settles`).toEqual([]);
    for (const event of eventNames) {
      const { now } = this.server[event];
      const drafts =
        event === this.shown ? (this.editor?.draftStatuses() ?? []) : [];
      const shownAsUnsaved =
        this.writes[event].getState().failures.length > 0 ||
        drafts.some(({ problem }) => problem);
      if (!shownAsUnsaved) {
        expect(now, `${order}: ${event}`).toEqual(this.intent[event]);
      }
      expect(now.title, order).toContain(event);
    }
    this.leave();
  }

  private shownTitle() {
    const [status] = this.editor?.draftStatuses() ?? [];
    return status?.draft.fields.title ?? this.item().serviceTitle;
  }

  typeEnd(end: string) {
    this.editor?.edit(this.item(), { endsAtLocal: `2028-08-10T${end}` });
  }

  shownEnd() {
    const [status] = this.editor?.draftStatuses() ?? [];
    return status?.draft.fields.endsAtLocal ?? this.item().endsAtLocal;
  }

  private unsavedTitle() {
    const [status] = this.editor?.draftStatuses() ?? [];
    return status && unsavedGroups(status.draft).includes("title")
      ? status.draft.fields.title
      : undefined;
  }

  private item() {
    const agenda = this.queryClient.getQueryData<WorkingAgenda>([this.shown]);
    const item = agenda?.items[0];
    if (!item) throw new Error("The agenda is not loaded.");
    return item;
  }

  private open() {
    const event = this.shown;
    const writes = this.writes[event];
    this.editor = undefined;
    this.leave = () => undefined;
    if (!writes.isIdle()) return;
    if (!this.queryClient.getQueryData([event])) {
      this.queryClient.setQueryData([event], this.agenda(event));
    }
    const query = new QueryObserver(this.queryClient, {
      queryKey: [event],
      queryFn: () => Promise.resolve(this.agenda(event)),
      refetchOnMount: writes.isIdle,
      retry: false,
    });
    const editor = new AgendaEditor({
      slug: event,
      agendas: this.agendas(),
      queryClient: this.queryClient,
      workingKey: [event],
      writes,
      onPublished: () => undefined,
    });
    const stopQuery = query.subscribe(() => undefined);
    const detach = editor.attach({
      openItem: () => undefined,
      openItemId: () => itemId,
    });
    expect(editor.getState().undo).toBeUndefined();
    this.editor = editor;
    this.leave = () => {
      detach();
      stopQuery();
    };
  }

  private agendas() {
    // Each request reaches the event it names, as on the real server.
    const agendas = {
      updateService: {
        mutate: (input: {
          slug: EventName;
          title: string;
          startsAtLocal: string;
          expectedRevision: number;
        }) =>
          this.save(input, (now) => ({
            ...now,
            title: input.title,
            start: input.startsAtLocal.slice(11),
          })),
      },
      move: {
        mutate: (input: {
          slug: EventName;
          startsAtLocal: string;
          expectedRevision: number;
        }) =>
          this.save(input, (now) => ({
            ...now,
            start: input.startsAtLocal.slice(11),
          })),
      },
      publish: {
        mutate: ({
          slug,
          expectedRevision,
        }: {
          slug: EventName;
          expectedRevision: number;
        }) =>
          this.send(slug, () => {
            const stored = this.server[slug];
            if (stored.revision !== expectedRevision) throw refused();
            // Publications of one event run in click order, so this one belongs to the oldest click.
            const [intended = []] = this.clicks[slug];
            const isCurrent = (field: keyof Content) =>
              intended.some((edit) => edit[field] === stored.now[field]);
            expect(
              { title: isCurrent("title"), start: isCurrent("start") },
              `${this.order.join(", ")}: published`,
            ).toEqual({ title: true, start: true });
            stored.published = { ...stored.now };
            this.publications += 1;
            return { revision: 1 };
          }),
      },
    };
    // Orders use only these three procedures; any other one throws.
    return agendas as unknown as ConstructorParameters<
      typeof AgendaEditor
    >[0]["agendas"];
  }

  private save(
    {
      slug: event,
      expectedRevision,
    }: { slug: EventName; expectedRevision: number },
    change: (now: Content) => Content,
  ) {
    return this.send(event, () => {
      const stored = this.server[event];
      if (stored.itemRevision !== expectedRevision) throw refused();
      stored.now = change(stored.now);
      stored.itemRevision += 1;
      stored.revision += 1;
      return { revision: stored.itemRevision };
    });
  }

  private send<T>(event: EventName, store: () => T): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const request: Request = {
        event,
        answer: (answer) => {
          this.requests = this.requests.filter((other) => other !== request);
          if (answer === "fail") {
            reject(new Error("Failed to fetch"));
            return;
          }
          try {
            const value = store();
            if (answer === "lose") reject(new Error("Failed to fetch"));
            else resolve(value);
          } catch (error: unknown) {
            if (!isRefusal(error)) this.broken.push(error);
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        },
      };
      this.requests.push(request);
    });
  }

  private answer(action: `${Answer} ${EventName}`) {
    const [answer, event] = action.split(" ");
    this.requests
      .find((request) => request.event === event)
      ?.answer(answer === "accept" || answer === "fail" ? answer : "lose");
  }

  private agenda(event: EventName): WorkingAgenda {
    const { itemRevision, now, revision } = this.server[event];
    return {
      revision,
      timezone: "UTC",
      startsOn: "2028-08-10",
      endsOn: "2028-08-11",
      rooms: [],
      unplacedProgramItems: [],
      items: [
        {
          id: itemId,
          kind: "service",
          programItemId: null,
          title: null,
          serviceTitle: now.title,
          serviceScope: "event",
          roomId: null,
          roomName: null,
          roomArchivedAt: null,
          ...times(now.start),
          revision: itemRevision,
          canceled: false,
          format: null,
          trackName: null,
          conflicts: [],
          problems: [],
          speakers: [],
        },
      ],
    };
  }
}

function content(event: EventName): Content {
  return { title: `${event} opening`, start: "09:00" };
}

function storedEvent(event: EventName): StoredEvent {
  return { revision: 1, itemRevision: 1, now: content(event) };
}

function times(start: string) {
  return {
    startsAtLocal: `2028-08-10T${start}`,
    endsAtLocal: "2028-08-10T10:00",
  };
}

function isRefusal(error: unknown) {
  return error instanceof Error && "data" in error;
}

function refused() {
  return Object.assign(new Error("This agenda item changed."), {
    data: { httpStatus: 409 },
  });
}
