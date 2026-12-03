// The composer's two controls (src/ui/chat/surfaces/composer.tsx): they offer what the workflows in force list
// (none of it in code): Depth each workflow that says when it fits, a user's own among them, and Swipe the
// modes of the workflow `swipe`; choosing a depth sends one ask and it shows as set until RPE says the turn took it,
// a swipe's mode and feedback go in one ask, and on a phone both fold into one button whose panel holds them.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { render } from "preact";
import { act } from "preact/test-utils";
import type { LiveEvent, RequestShown, WorkflowView } from "../../../src/shared/api";
import { choicesOf } from "../../../src/ui/chat/choices";
import { chatOfScope, Composer } from "../../../src/ui/chat/surfaces/composer";
import type { Viewport } from "../../../src/frontend/layout";
import type { FrameEnv } from "../../../src/ui/chat/surface";
import type { LiveListener, RpeClient } from "../../../src/ui/client";
import { createStore } from "../../../src/ui/store";
import { createUiSettings } from "../../../src/ui/ui-settings";
import { openPage, type Page, type PageElement, PageEvent } from "../kept/dom";

let page: Page;
beforeAll(() => {
  page = openPage();
});
afterAll(() => page.close());

const flow = (name: string, also: Partial<WorkflowView> = {}): WorkflowView => ({ name, path: `workflows/${name}.md`, level: "shipped", replaces: [], phases: [], header: {}, ...also });
// As the route lists them, by name: three chosen ones, one handed for a situation only, one the user added, and the swipe's.
const WORKFLOWS: WorkflowView[] = [
  flow("assisted", { when: "one look-up, then write", header: { when: "one look-up, then write" } }),
  flow("direct", { when: "no look-up, ruling or invention" }),
  flow("full", { when: "several minds" }),
  flow("group", { situations: ["group"] }),
  flow("heist", { level: "global", path: "files/workflows/heist.md", when: "a plan carried out in steps" }),
  flow("swipe", { situations: ["swipe", "regenerate"], header: { situations: ["swipe", "regenerate"], modes: { "another-telling": "the same outcomes, told differently", afresh: "the turn run again" } } }),
];

interface Recorded {
  env: FrameEnv;
  posted: unknown[];
  deleted: string[];
  publish(events: Pick<LiveEvent, "kind">[]): void;
}

function recorded(viewport: Viewport = { width: 1280, height: 800, coarse: false }): Recorded {
  const posted: unknown[] = [];
  const deleted: string[] = [];
  let waiting: RequestShown[] = [];
  const listeners = new Set<LiveListener>();
  const call = async (key: string, params: Record<string, string>, options?: { body?: unknown }): Promise<unknown> => {
    if (key === "GET /api/v1/agents/workflows") return { chat: "c1", workflows: WORKFLOWS };
    if (key === "GET /api/v1/chats/:chat/requests") return { requests: waiting };
    if (key === "POST /api/v1/chats/:chat/requests") {
      posted.push(options?.body);
      const body = options?.body as { kind: "depth" | "swipe"; choice: string; words?: string };
      const request = { id: `q${posted.length}`, chat: "c1", kind: body.kind, asked: { choice: body.choice, words: body.words ?? null }, played: false, message: null, turn: null, at: 1 } as RequestShown;
      waiting = [...waiting.filter((r) => r.kind !== body.kind), request];
      return { request };
    }
    if (key === "DELETE /api/v1/chats/:chat/requests/:request") {
      deleted.push(params.request as string);
      waiting = waiting.filter((r) => r.id !== params.request);
      return { withdrawn: true };
    }
    throw new Error(`No route ${key}.`);
  };
  const client = {
    call,
    follow(_chat: string, listener: LiveListener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as RpeClient;
  const env: FrameEnv = { client, chat: createStore<string | null>("c1"), open: () => undefined, settings: createUiSettings(null), timers: { now: () => 0, setTimeout: () => 0, clearTimeout: () => undefined }, host: { viewport: createStore(viewport) } as unknown as FrameEnv["host"], kept: (() => new Promise(() => undefined)) as FrameEnv["kept"] };
  return {
    env,
    posted,
    deleted,
    publish(events) {
      waiting = [];
      for (const listener of listeners) listener.events(events.map((event, at) => ({ chat: "c1", seq: at + 1, at, data: {}, ...event }) as LiveEvent), null);
    },
  };
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
    await new Promise((done) => setTimeout(done, 1));
  });
}

const words = (el: PageElement | null): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

async function mounted(rpe: Recorded) {
  const root = page.document.createElement("div");
  page.document.body.append(root);
  await act(() => render(<Composer env={rpe.env} chat="c1" />, root as unknown as HTMLElement));
  await settle();
  // The panels are drawn in the page's body, beside the composer rather than in it.
  const body = page.document.body;
  return {
    root,
    body,
    async press(el: PageElement | undefined): Promise<void> {
      if (el === undefined) throw new Error("no such control");
      await act(() => el.click());
      await settle();
    },
    button: (label: string): PageElement | undefined => body.querySelectorAll("button").find((b) => words(b) === label || b.getAttribute("aria-label") === label),
    option: (name: string): PageElement | undefined => body.querySelectorAll('[role="radio"]').find((b) => words(b.querySelector(".rpe-chat-opt-name")) === name),
    unmount: () => act(() => render(null, root as unknown as HTMLElement)),
  };
}

describe("the composer's controls", () => {
  test("the choices are what the workflows in force list, in their order; the chat is the anchor's own", () => {
    const { depths, modes } = choicesOf(WORKFLOWS);
    expect(depths).toEqual([
      { name: "assisted", about: "one look-up, then write" },
      { name: "direct", about: "no look-up, ruling or invention" },
      { name: "full", about: "several minds" },
      { name: "heist", about: "a plan carried out in steps" },
    ]);
    expect(modes).toEqual([
      { name: "another-telling", about: "the same outcomes, told differently" },
      { name: "afresh", about: "the turn run again" },
    ]);
    expect(choicesOf(WORKFLOWS.filter((w) => w.name !== "swipe")).modes).toEqual([]);
    expect(chatOfScope("chat:c-9:input-tools-right")).toBe("c-9");
    expect(chatOfScope("message:m1:bubble:body-after")).toBeNull();
  });

  test("choosing a depth sends one ask and shows it set, until RPE says the turn took it; a workflow the user adds is offered; a swipe's mode and feedback go in one ask", async () => {
    const rpe = recorded();
    const { body, press, button, option, unmount } = await mounted(rpe);

    await press(button("Depth for the next message"));
    expect(body.querySelectorAll('[role="radio"]').map((b) => words(b.querySelector(".rpe-chat-opt-name")))).toEqual(["None", "assisted", "direct", "full", "heist"]);
    await press(option("assisted"));
    expect(rpe.posted).toEqual([{ kind: "depth", choice: "assisted" }]);
    expect(button("Depth for the next message: assisted")).toBeDefined();

    rpe.publish([{ kind: "requests" }]);
    await settle();
    expect(button("Depth for the next message")).toBeDefined();

    await press(button("How the next swipe is played"));
    await press(option("afresh"));
    const feedback = body.querySelectorAll("textarea")[0];
    if (feedback === undefined) throw new Error("no feedback field");
    feedback.value = "Too slow to start.";
    await act(() => {
      feedback.dispatchEvent(new PageEvent("input"));
    });
    await press(button("Set for the next swipe"));
    expect(rpe.posted.at(-1)).toEqual({ kind: "swipe", choice: "afresh", words: "Too slow to start." });
    expect(rpe.posted).toHaveLength(2);
    await unmount();
  });

  test("on a phone the input row holds one button, and its panel both controls: a depth is held without closing it, and Set holds the swipe", async () => {
    const rpe = recorded({ width: 390, height: 844, coarse: true });
    const { root, body, press, button, option, unmount } = await mounted(rpe);
    expect(root.querySelectorAll("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Depth and swipe for the next message"]);

    await press(button("Depth and swipe for the next message"));
    await press(option("heist"));
    expect(rpe.posted).toEqual([{ kind: "depth", choice: "heist" }]);
    expect(body.querySelectorAll('[role="radiogroup"]').map((g) => g.getAttribute("aria-label"))).toEqual(["Depth", "Swipe mode"]);

    await press(option("afresh"));
    await press(button("Set for the next swipe"));
    expect(rpe.posted.at(-1)).toEqual({ kind: "swipe", choice: "afresh" });
    expect(body.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    expect(button("Depth and swipe for the next message: depth heist, swipe afresh")).toBeDefined();
    await unmount();
  });
});
