// The Assistant page, from invented replies of RPE's talks routes and invented live events: the threads of the chat and of no chat;
// a thread with each kind of entry (his message, one he gave while it worked, the agent's words and thinking, a tool call with its
// receipt and an Undo per change); an answer streamed from the live socket and laid after the entries until they are read with it;
// Undo saying what it undid; a message sent while the agent works, and how it joined; an approval ask matched to the chat's waiting
// question and answered; the harness that keeps no threads (503) said in words; and the page's place in both shells.

import { describe, expect, test } from "bun:test";
import { h } from "preact";
import type { LiveEvent, TalkEntryShown, TalkRead, TalkShown } from "../../src/shared/api";
import { RpeError } from "../../src/ui/client";
import { PAGES } from "../../src/ui/page-list";
import { type AssistantShown, openDesk } from "../../src/ui/pages/assistant/desk";
import { afterRead, answerParts, applyPiece, changeRows, matchAsks, NO_TAIL } from "../../src/ui/pages/assistant/model";
import { AssistantView, type AssistantViewProps } from "../../src/ui/pages/assistant/view";
import { askingClient, settle } from "./asking";
import { banners, elements, expand, press, textOf } from "./vnodes";

const CHAT = "chat-harbour";
const AGENT = { id: "assistant", definition: "assistant" };

function talk(over: Partial<TalkShown> = {}): TalkShown {
  return { id: "talk-1", chat: CHAT, agent: "assistant", opened: 1_000, last: 2_000, state: "open", run: null, first: "Build me a harbour town", ...over };
}

const ENTRIES: TalkEntryShown[] = [
  { kind: "user", id: "e1", at: 1_000, text: "Build me a harbour town" },
  { kind: "agent", id: "e2", at: 1_100, agent: AGENT, text: "I will start with **the docks**.", thinking: "He wants a town by the sea." },
  { kind: "tool", id: "e3", at: 1_200, agent: AGENT, call: "c1", tool: "world_create", arguments: { name: "Saltmere" }, answer: 'Made the world Saltmere.{"receipt":{"changed":["world Saltmere"],"changes":[7,8]}}', changes: [7, 8], undone: [], worded: [{ change: 7, op: "world.create", words: null, secret: false, with: [7] }, { change: 8, op: "world.lore", words: null, secret: false, with: [8] }] },
  { kind: "tool", id: "e3s", at: 1_210, agent: AGENT, call: "c2", tool: "tool_search", arguments: { words: "list the worlds" }, answer: "worlds_list (worlds): Your worlds.", changes: [], undone: [], worded: [] },
  { kind: "tool", id: "e3u", at: 1_220, agent: AGENT, call: "c3", tool: "tool_use", arguments: { name: "worlds_list", args: {} }, answer: "Saltmere.", changes: [], undone: [], worded: [] },
  { kind: "user", id: "e4", at: 1_300, text: "Add a lighthouse too", steer: true },
  { kind: "user", id: "e4b", at: 1_350, text: "And a breakwater", unanswered: true },
];

function view(shown: AssistantShown, over: Partial<AssistantViewProps> = {}) {
  const pressed: unknown[] = [];
  const props: AssistantViewProps = {
    shown,
    starting: false,
    gateOpen: true,
    gateOfChat: true,
    draft: "",
    inChat: true,
    offline: null,
    onGate: (open) => pressed.push(["gate", open]),
    onDraft: (text) => pressed.push(["draft", text]),
    onInChat: (v) => pressed.push(["in chat", v]),
    onOpen: (id) => pressed.push(["open", id]),
    onStart: () => pressed.push("start"),
    onSend: () => pressed.push("send"),
    onMore: (list) => pressed.push(["more", list]),
    onEarlier: () => pressed.push("earlier"),
    onStop: () => pressed.push("stop"),
    onClose: () => pressed.push("close"),
    onUndo: (change) => pressed.push(["undo", change]),
    onAnswer: (call, go) => pressed.push(["answer", call, go]),
    enterMode: "device",
    touch: false,
    onEnterMode: (mode) => pressed.push(["enter", mode]),
    enterProblem: null,
    drafting: false,
    onDrafting: (to) => pressed.push(["drafting", to]),
    whileBusy: null,
    behind: false,
    onLatest: () => pressed.push("latest"),
    ...over,
  };
  const tree = expand(h(AssistantView, props));
  return { tree, text: textOf(tree), pressed };
}

/** A desk over an asking client, with what it shows now. */
function desk() {
  const { client, asked } = askingClient();
  let shown: AssistantShown | null = null;
  const d = openDesk(client, CHAT, (next) => (shown = next));
  const now = (): AssistantShown => {
    if (shown === null) throw new Error("The desk showed nothing yet.");
    return shown;
  };
  const ask = (key: string) => {
    const found = asked.filter((a) => a.key === key).at(-1);
    if (found === undefined) throw new Error(`Nothing asked of ${key}`);
    return found;
  };
  return { d, asked, now, ask };
}

const piece = (say: string, text?: string): LiveEvent => ({ chat: CHAT, seq: 1, kind: "talk", at: 0, data: { talk: "talk-1", say: say as "content", ...(text === undefined ? {} : { text }) } });
const record = (event: object): LiveEvent => ({ chat: CHAT, seq: 2, kind: "trace", at: 0, data: { seq: 1, run: "run-1", scope: { user: "u", chat: CHAT, session: "talk-1" }, at: 0, agent: AGENT, event } }) as unknown as LiveEvent;

async function opened(running: boolean) {
  const t = desk();
  t.ask("GET /api/v1/talks").answer({ items: [], next: null });
  t.d.open("talk-1");
  const read: TalkRead = { talk: talk(running ? { run: "run-1" } : {}), entries: ENTRIES, before: null };
  t.ask("GET /api/v1/talks/:talk").answer(read);
  await settle();
  return t;
}

describe("the Assistant page", () => {
  test("lists the chat's threads and those of no chat, each with whether it is at work; with none, says what it is for", async () => {
    const t = desk();
    const lists = t.asked.filter((a) => a.key === "GET /api/v1/talks");
    expect(lists.map((a) => a.query)).toEqual([{ chat: CHAT }, { chat: "none" }]);
    lists[0]?.answer({ items: [talk({ run: "run-1" })], next: null });
    lists[1]?.answer({ items: [talk({ id: "talk-2", chat: null, first: "A world before any chat", state: "closed" })], next: null });
    await settle();
    const { text } = view(t.now());
    expect(text).toContain("Build me a harbour town");
    expect(text).toContain("at work");
    expect(text).toContain("A world before any chat");
    expect(text).toContain("closed");

    const empty = desk();
    for (const a of empty.asked) a.answer({ items: [], next: null });
    await settle();
    const welcome = view(empty.now());
    expect(welcome.text).toContain("Your own agent outside the story");
    expect(elements(welcome.tree).filter((e) => e.props["data-talk-asks"] !== undefined)).toHaveLength(1);
  });

  test("a harness that keeps no threads (503) is said in words", async () => {
    const t = desk();
    for (const a of t.asked) a.fail(new RpeError(503, "This RPE's harness keeps no threads: the Assistant needs RPH's build 3."));
    await settle();
    expect(banners(view(t.now()).tree)).toContainEqual({ title: "The Assistant cannot work here yet", text: "The Assistant cannot work here yetThe Assistant is not available here: This RPE's harness keeps no threads: the Assistant needs RPH's build 3." });
  });

  test("a thread shows each kind of entry: his messages (one given at work, marked), the agent's words and thinking, a tool call with what it changed and an Undo per change", async () => {
    const t = await opened(false);
    const { tree, text } = view(t.now());
    expect(text).toContain("Build me a harbour town");
    expect(text).toContain("the docks");
    expect(text).toContain("He wants a town by the sea.");
    expect(text).toContain("world_create");
    expect(text).toContain("It changed: world Saltmere.");
    expect(text).toContain("Given while it worked: it took this into the work it was doing.");
    // A message no run took says so, and that the next one takes it up.
    expect(elements(tree).filter((e) => e.props["data-unanswered"] === "true").map((e) => e.props["data-entry"])).toEqual(["e4b"]);
    expect(text).toContain("Not answered: your next message takes it up.");
    expect(elements(tree).filter((e) => e.type === "button" && textOf(e.props.children) === "Undo")).toHaveLength(2);
    // With spoilers shut, its thinking and what a tool was asked wait behind the gate; what changed and its Undo do not.
    const shut = view(t.now(), { gateOpen: false });
    expect(shut.text).not.toContain("He wants a town by the sea.");
    expect(shut.text).not.toContain("Saltmere\"");
    expect(shut.text).toContain("It changed: world Saltmere.");
  });

  test("an answer streams in from the live socket after the entries, and once they are read with it, it shows once", async () => {
    const t = await opened(true);
    t.d.heard([piece("thinking", "The lighthouse goes "), piece("thinking", "on the point."), piece("content", "A lighthouse "), piece("content", "on the point.")], false);
    let shown = view(t.now()).text;
    expect(shown).toContain("The lighthouse goes on the point.");
    expect(shown).toContain("A lighthouse on the point.");
    const before = t.asked.filter((a) => a.key === "GET /api/v1/talks/:talk").length;
    t.d.heard([piece("finish")], false);
    const reads = t.asked.filter((a) => a.key === "GET /api/v1/talks/:talk");
    expect(reads.length).toBe(before + 1);
    reads.at(-1)?.answer({ talk: talk(), entries: [...ENTRIES, { kind: "agent", id: "e5", at: 1_400, agent: AGENT, text: "A lighthouse on the point." }], before: null });
    await settle();
    shown = view(t.now()).text;
    expect(shown.split("A lighthouse on the point.").length - 1).toBe(1);
    expect(t.now().thread?.tail).toEqual(NO_TAIL);
  });

  test("Undo undoes one change and says what it undid", async () => {
    const t = await opened(false);
    t.d.undo(7);
    const undo = t.ask("POST /api/v1/talks/:talk/changes/:change/undo");
    expect(undo.params).toEqual({ talk: "talk-1", change: "7" });
    undo.answer({ recorded: ["c-31"], left: [], leftWords: [] });
    await settle();
    expect(view(t.now()).text).toContain("Undone: 1 change was recorded to reverse it.");
    expect(elements(view(t.now()).tree).filter((e) => e.type === "button" && textOf(e.props.children) === "Undo")).toHaveLength(1);
  });

  test("a message while the agent works joins its work, and the page says how", async () => {
    const t = await opened(true);
    let taken = false;
    t.d.say("Make the lighthouse red", true, () => (taken = true));
    const sent = t.ask("POST /api/v1/talks/:talk/messages");
    expect(sent.body).toEqual({ message: "Make the lighthouse red", gate: true });
    sent.answer({ talk: talk({ run: "run-1" }) });
    await settle();
    expect(taken).toBe(true);
    expect(view(t.now()).text).toContain("Sent while it works: it joins the work going on");
    const { pressed, tree } = view(t.now());
    press(tree, "Stop");
    expect(pressed).toEqual(["stop"]);
  });

  test("an approval ask of its run is matched to the chat's waiting question and answered through the approvals route", async () => {
    const t = await opened(true);
    t.d.heard([record({ kind: "approval_asked", callId: "c9", tool: "world_apply", lane: "engine" })], false);
    t.ask("GET /api/v1/chats/:chat/state").answer({ chips: [{ id: "approval:ap-1", kind: "confirm", label: "world_apply", detail: "engine", actions: [], expires: "next_send" }] });
    await settle();
    const { text, pressed, tree } = view(t.now());
    expect(text).toContain("It waits for your word before world_apply");
    press(tree, "Go ahead");
    expect(pressed).toEqual([["answer", "c9", true]]);
    t.d.answer("c9", true);
    const answer = t.ask("POST /api/v1/chats/:chat/approvals/:approval/answer");
    expect([answer.params, answer.body]).toEqual([{ chat: CHAT, approval: "ap-1" }, { go: true }]);
    answer.answer({ answered: true, state: "answered" });
    await settle();
    expect(view(t.now()).text).toContain("Your word on world_apply: go ahead.");
  });

  test("Enter in the composer sends, the Welcome's asks fill it, and the page is in both shells' bars, with or without a chat", () => {
    const { tree, pressed } = view({ chat: CHAT, lists: { chat: { items: [], next: null, loading: false, problem: null }, none: { items: [], next: null, loading: false, problem: null } }, open: null, thread: null, unavailable: null, sending: false, sendProblem: null }, { starting: true, draft: "Hello" });
    const area = elements(tree).find((e) => e.type === "textarea");
    const onKeyDown = area?.props.onKeyDown as (event: { key: string; shiftKey: boolean; isComposing: boolean; preventDefault(): void }) => void;
    onKeyDown({ key: "Enter", shiftKey: true, isComposing: false, preventDefault: () => undefined });
    onKeyDown({ key: "Enter", shiftKey: false, isComposing: false, preventDefault: () => undefined });
    expect(pressed).toEqual(["send"]);
    expect(PAGES.find((p) => p.id === "assistant")).toMatchObject({ title: "Assistant", shells: ["web", "drawer"], needsChat: false, withChat: true, often: true, order: 15 });
  });
});

describe("the Assistant page's model", () => {
  test("a tool reached through tool_use is named in its row, with what it went through, and a search says what it looked for, the gate shut or open", async () => {
    const t = await opened(false);
    for (const gateOpen of [false, true]) {
      const { tree } = view(t.now(), { gateOpen });
      const row = (id: string) => elements(tree).find((e) => e.props["data-entry"] === id);
      expect(textOf(row("e3u"))).toStartWith("worlds_listthrough tool_use");
      expect(textOf(row("e3s"))).toStartWith("tool_searchLooked for tools: “list the worlds”");
    }
  });

  test("the tail keeps only what came after a read was asked; a tool's answer gives up its receipt; asks take the waiting questions in order", () => {
    const tail = applyPiece(applyPiece(NO_TAIL, { say: "content", text: "one " }), { say: "content", text: "two" });
    expect(afterRead(tail, { thinking: 0, content: 4 }).content).toBe("two");
    expect(afterRead(tail, { thinking: 0, content: 7 })).toEqual(NO_TAIL);
    expect(answerParts('Done.{"receipt":{"changed":["a"],"changes":[3]}}')).toEqual({ words: "Done.", receipt: { changed: ["a"], changes: [3] } });
    expect(answerParts("No receipt here.")).toEqual({ words: "No receipt here.", receipt: null });
    const asks = matchAsks(
      [
        { callId: "c1", tool: "t", lane: "engine", approval: null, answer: null },
        { callId: "c2", tool: "t", lane: "engine", approval: null, answer: null },
      ],
      [
        { id: "ap-1", tool: "t", lane: "engine" },
        { id: "ap-2", tool: "t", lane: "engine" },
      ],
    );
    expect(asks.map((a) => a.approval)).toEqual(["ap-1", "ap-2"]);
  });

  test("a tool call's Undo rows: one per edit, in the change's own words, a wording that may hold a secret said only with the gate open", () => {
    const call: Extract<TalkEntryShown, { kind: "tool" }> = {
      kind: "tool",
      id: "e9",
      at: 1,
      agent: AGENT,
      call: "c9",
      tool: "tool_use",
      arguments: { name: "gm_time", args: {} },
      answer: "Done.",
      changes: [1, 2, 3],
      undone: [3],
      worded: [
        { change: 1, op: "store.marker", words: "Paused the clock", secret: false, with: [1, 2] },
        { change: 2, op: "engine.pause", words: null, secret: false, with: [2, 1] },
        { change: 3, op: "set", words: "Mara: secret is now the heir", secret: true, with: [3] },
      ],
    };
    expect(changeRows(call, call.changes, false)).toEqual([
      { change: 1, ids: [1, 2], words: "Paused the clock", own: true, undone: false },
      { change: 3, ids: [3], words: "set, by its call of gm_time", own: false, undone: true },
    ]);
    expect(changeRows(call, call.changes, true).map((r) => r.words)).toEqual(["Paused the clock", "Mara: secret is now the heir"]);
    // Changes the read did not word (a receipt's alone) keep a row each, named by kind.
    expect(changeRows({ ...call, worded: [] }, [4], false)).toEqual([{ change: 4, ids: [4], words: "a change, by its call of gm_time", own: false, undone: false }]);
  });
});
