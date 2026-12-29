import { expect, test } from "vitest";

import {
  emptyKeptDraft,
  type KeptDraft,
  type ProposalViewer,
} from "../src/client/proposal-draft-store";
import {
  chooseDraft,
  confirmProposalReturn,
  findProposalReturn,
  openDraft,
  removeDraftVersion,
  saveDraft,
  secureTabForUser,
  startProposalReturn,
} from "../src/client/proposal-drafts";

import {
  ada,
  bea,
  MemoryStorage,
  scopeFor,
  withTitle,
} from "./proposal-drafts-support";

function without(titles: Record<string, string>, draftId: string) {
  return Object.fromEntries(
    Object.entries(titles).filter(([id]) => id !== draftId),
  );
}

// Intent: approved QA problem C01. A visit, an account switch or a resumed tab never submits a
// draft or shows it to someone else, and only a deliberate, unchanged, verified return submits.
// The approved answer on closed tabs: a draft that names an address waits for that address.
test("submits only after an unchanged verified return in every order of steps", () => {
  type State = {
    tab: MemoryStorage;
    browser: MemoryStorage;
    viewer: ProposalViewer;
    draft?: KeptDraft | undefined;
    historyDraftId?: string | undefined;
    // What the person did, tracked apart from the code under test.
    signedInSinceWriting: boolean;
    written: Record<string, string>;
    // Signed-out drafts that name an address, which closing the tab must not lose.
    addressed: Record<string, string>;
    asked?: { id: string; draftId: string; written: string } | undefined;
  };
  let submissions = 0;

  function open(
    state: State,
    arrival: { draftId?: string | undefined; returnId?: string | undefined },
    mayContinue: boolean,
    maySubmit: boolean,
    order: string,
  ) {
    const opened = openDraft(state, scopeFor(state.viewer), arrival);
    const shown = JSON.stringify(opened);
    const mayRead = [
      ...(state.viewer?.id === ada.id || (!state.viewer && mayContinue)
        ? ["ada wrote"]
        : []),
      ...(state.viewer?.id === bea.id ? ["bea wrote"] : []),
    ];
    for (const other of ["ada wrote", "bea wrote"]) {
      if (mayRead.includes(other)) continue;
      if (shown.includes(other)) throw new Error(`${order} showed ${other}`);
    }
    if (opened.submit !== maySubmit) {
      throw new Error(
        `${order} ${opened.submit ? "submitted" : "did not submit"}`,
      );
    }
    state.draft = opened.draft;
    if (opened.submit) {
      submissions += 1;
      if (opened.draft.coreAnswers.title !== state.asked?.written) {
        throw new Error(`${order} submitted other content`);
      }
      removeDraftVersion(state, scopeFor(state.viewer), opened.draft);
      state.addressed = without(state.addressed, opened.draft.clientDraftId);
      state.draft = undefined;
    }
  }

  function signInElsewhere(state: State, next: typeof ada) {
    if (state.viewer?.id === next.id) return false;
    state.viewer = next;
    secureTabForUser(state, next.id);
    state.draft = undefined;
    state.asked = undefined;
    state.signedInSinceWriting = true;
    return true;
  }

  function edit(state: State, order: string, withAddress: boolean) {
    if (!state.draft) return false;
    const writer = state.viewer?.id === bea.id ? "bea" : "ada";
    const title = `${writer} wrote ${order.length}`;
    const { draft } = saveDraft(
      state,
      scopeFor(state.viewer),
      state.draft,
      withTitle(state.draft, title, withAddress ? `${writer}@example.com` : ""),
    );
    state.draft = draft;
    if (state.viewer) {
      if (draft.clientDraftId in state.addressed) {
        state.addressed = { ...state.addressed, [draft.clientDraftId]: title };
      }
      return true;
    }
    state.historyDraftId = draft.clientDraftId;
    state.written = { ...state.written, [draft.clientDraftId]: title };
    state.signedInSinceWriting = false;
    const rest = without(state.addressed, draft.clientDraftId);
    state.addressed = withAddress
      ? { ...rest, [draft.clientDraftId]: title }
      : rest;
    return true;
  }

  function expectReachable(state: State, order: string) {
    const stores = { tab: new MemoryStorage(), browser: state.browser.copy() };
    const scope = scopeFor(ada);
    for (const choice of openDraft(stores, scope, {}).available) {
      if (choice.source !== "own") chooseDraft(stores, scope, choice);
    }
    const { available, draft } = openDraft(stores, scope, {});
    const titles = [draft.coreAnswers.title, ...available.map((o) => o.title)];
    for (const title of Object.values(state.addressed)) {
      if (!titles.includes(title)) {
        throw new Error(`${order} lost ${title}`);
      }
    }
  }

  // Each returns false when the step is impossible in that state.
  const events: Record<string, (state: State, order: string) => boolean> = {
    visit(state, order) {
      open(state, {}, false, false, order);
      state.historyDraftId = undefined;
      return true;
    },
    back(state, order) {
      if (!state.historyDraftId) return false;
      open(
        state,
        { draftId: state.historyDraftId },
        !state.signedInSinceWriting,
        false,
        order,
      );
      return true;
    },
    edit: (state, order) => edit(state, order, true),
    "edit without an address": (state, order) => edit(state, order, false),
    "close the tab"(state) {
      state.tab = new MemoryStorage();
      state.draft = undefined;
      state.historyDraftId = undefined;
      state.asked = undefined;
      return true;
    },
    ask(state) {
      if (!state.draft?.coreAnswers.speakerEmail || state.viewer) return false;
      state.asked = {
        id: startProposalReturn(state, scopeFor(null), state.draft),
        draftId: state.draft.clientDraftId,
        written: state.draft.coreAnswers.title,
      };
      state.draft = undefined;
      return true;
    },
    "verify as Ada"(state, order) {
      if (!state.asked || state.viewer) return false;
      const { asked } = state;
      confirmProposalReturn(state, asked.id, ada);
      state.viewer = ada;
      secureTabForUser(state, ada.id);
      const verified = findProposalReturn(state, asked.id)?.verified;
      open(
        state,
        { returnId: verified ? asked.id : undefined },
        false,
        asked.written === state.written[asked.draftId],
        order,
      );
      state.asked = undefined;
      state.signedInSinceWriting = true;
      return true;
    },
    "sign in as Ada elsewhere": (state) => signInElsewhere(state, ada),
    "sign in as Bea elsewhere": (state) => signInElsewhere(state, bea),
    "sign out"(state) {
      if (!state.viewer) return false;
      state.viewer = null;
      state.draft = undefined;
      return true;
    },
  };

  function explore(
    state: State,
    order: string[],
    remaining: number,
    steps: Array<[string, (typeof events)[string]]>,
  ) {
    if (remaining === 0) {
      expectReachable(state, order.join(" > "));
      return;
    }
    for (const [event, apply] of steps) {
      const next: State = {
        ...state,
        tab: state.tab.copy(),
        browser: state.browser.copy(),
      };
      const nextOrder = [...order, event];
      if (!apply(next, nextOrder.join(" > "))) continue;
      explore(next, nextOrder, remaining - 1, steps);
    }
  }

  function start(): State {
    return {
      tab: new MemoryStorage(),
      browser: new MemoryStorage(),
      viewer: null,
      signedInSinceWriting: false,
      written: {},
      addressed: {},
    };
  }

  const all = Object.entries(events);
  explore(start(), [], 6, all);
  // Seven steps of all ten kinds take longer than a check on every change may.
  const inOneTab = all.filter(
    ([kind]) => kind !== "close the tab" && kind !== "edit without an address",
  );
  explore(start(), [], 7, inOneTab);
  expect(submissions).toBeGreaterThan(0);
}, 20_000);

// Intent: approved QA problems C01 and H04. Drafts saved before this change have no owner.
test("opens an earlier unowned draft only for the address it names", () => {
  const stores = { tab: new MemoryStorage(), browser: new MemoryStorage() };
  const earlierKey = "openboard:proposal-draft:harbour";
  const earlier = JSON.stringify({
    clientDraftId: "0c1c9d0e-7a26-4f31-8a50-1b0d5ab6a0a1",
    submitAfterSignIn: true,
    step: 2,
    coreAnswers: {
      title: "Keeping ferries on time",
      abstract: "How a small harbour team rebuilt its timetable service.",
      format: "Talk",
      track: "6a0de1a5-7d0e-4a87-9d8f-0b7d3f5f0c2e",
      speakerName: "Ada Moreno",
      speakerEmail: ada.email,
    },
    customAnswers: {},
    fileAnswers: {},
  });
  stores.browser.setItem(earlierKey, earlier);

  for (const viewer of [null, bea]) {
    const opened = openDraft(stores, scopeFor(viewer), {});
    expect(opened).toMatchObject({
      submit: false,
      available: [],
      hidden: ["addressed"],
      draft: { coreAnswers: { title: "", speakerEmail: "" } },
    });
    expect(stores.browser.getItem(earlierKey)).toBe(earlier);
  }

  const visit = openDraft(stores, scopeFor(ada), {});
  expect(visit).toMatchObject({
    submit: false,
    draft: { coreAnswers: { title: "" } },
    available: [{ source: "earlier" }],
  });
  for (const choice of visit.available) {
    chooseDraft(stores, scopeFor(ada), choice);
  }
  expect(openDraft(stores, scopeFor(ada), {})).toMatchObject({
    submit: false,
    draft: { coreAnswers: { title: "Keeping ferries on time" } },
  });
  expect(stores.browser.getItem(earlierKey)).toBeNull();
});

// Intent: the approved answer on drafts with no address yet. The tab that wrote one offers it to
// whoever signs in there, and only a click opens it.
test("offers a draft without an address only in the tab that wrote it", () => {
  const stores = { tab: new MemoryStorage(), browser: new MemoryStorage() };
  const { draft } = saveDraft(
    stores,
    scopeFor(null),
    openDraft(stores, scopeFor(null), {}).draft,
    withTitle(emptyKeptDraft(), "Tide tables", ""),
  );
  expect(stores.browser.length).toBe(0);
  const otherTab = { ...stores, tab: new MemoryStorage() };
  for (const viewer of [null, ada]) {
    expect(openDraft(otherTab, scopeFor(viewer), {})).toMatchObject({
      available: [],
      hidden: [],
    });
  }

  const visit = openDraft(stores, scopeFor(ada), {});
  expect(visit).toMatchObject({
    submit: false,
    draft: { coreAnswers: { title: "" } },
    available: [{ draftId: draft.clientDraftId, source: "unaddressed" }],
    hidden: [],
  });
  expect(JSON.stringify(visit)).not.toContain("Tide tables");
  expect(openDraft(stores, scopeFor(null), {})).toMatchObject({
    available: [],
    hidden: ["unaddressed"],
  });

  for (const choice of visit.available) {
    chooseDraft(stores, scopeFor(ada), choice);
  }
  expect(openDraft(stores, scopeFor(ada), {})).toMatchObject({
    draft: { coreAnswers: { title: "Tide tables" } },
    available: [],
  });
});

// Intent: H04, for two tabs that share a signed-out draft from before its address was typed.
test("keeps both versions when two signed-out tabs add the address", () => {
  const browser = new MemoryStorage();
  const first = { tab: new MemoryStorage(), browser };
  const scope = scopeFor(null);
  const { draft } = saveDraft(
    first,
    scope,
    openDraft(first, scope, {}).draft,
    withTitle(emptyKeptDraft(), "Tide tables", ""),
  );
  const second = { tab: first.tab.copy(), browser };
  saveDraft(first, scope, draft, withTitle(draft, "From tab one", ada.email));
  saveDraft(second, scope, draft, withTitle(draft, "From tab two", ada.email));
  expect(browser.contents()).toContain("From tab one");
  expect(browser.contents()).toContain("From tab two");
});
