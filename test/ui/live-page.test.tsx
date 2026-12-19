// 4.1.1 PLAN §§2A, 2B, 4. The stage and sidecar share one real Chord
// session. Every room read, post and submission stays with its actor.
import { expect, test } from "bun:test";
import { render } from "preact";
import { act } from "preact/test-utils";
import { connectRphDaemon, type RoomSummary, type SessionClient, type RphSessionClient } from "rp-harness/client";
import type { PlaceRecord, StagePerson, TurnLedgerReply } from "../../src/shared/api";
import { previewLink } from "../../dev/preview/ui/mock-rph";
import { Outline, Draft } from "../../src/ui/live/outline";
import { Ledger } from "../../src/ui/live/review";
import { audience, direct, perspectives, ruling, Stage } from "../../src/ui/live/stage";
import { MapView, Tabletop } from "../../src/ui/live/tabletop";
import { AppContext, type UiApp } from "../../src/ui/app";
import { useSceneRevision } from "../../src/ui/pages/live/page";
import type { LiveListener, RpeClient } from "../../src/ui/client";
import { trial, TrialCard } from "../../src/ui/live/trial";
import { jobScope } from "../../src/ui/pages/jobs/words";
import { withEvidence, type Pins } from "../../src/ui/rph/evidence-picker";
import { openPage } from "./kept/dom";
import { CHAT } from "./recorded";
import { expand, textOf } from "./vnodes";

const director = { id: "director", name: "Director", conversationId: 2 };
const author = { id: "author", name: "Author", conversationId: 5 };
const room = (id: string, members = ["director", "referee"]): RoomSummary =>
  ({ id, members, revision: 1, parts: {}, messageCount: 0 });

test("a stage and both knot spellings require membership, even for named former members", () => {
  expect(audience(room("play/quay"), "director")).toBe("public");
  for (const id of ["play/director/referee", "play/quay/referee+director"]) {
    expect(audience(room(id), "director")).toBe("private");
    expect(audience(room(id), "author")).toBeUndefined();
    expect(audience(room(id, ["referee"]), "director")).toBeUndefined();
    expect(audience(room(id, ["author"]), "author")).toBeUndefined();
  }
  expect(audience(room("play/quay/a/b"), "director")).toBeUndefined();
});

test("a mounted stage releases the whisper when the reader changes and never exposes it in Sidecar", async () => {
  const client = await connectRphDaemon({ openLink: previewLink });
  const session = await client.openSession("story-" + CHAT);
  const page = openPage();
  const root = document.body;
  const names = new Map([["character:pilot", "West Pier Pilot"]]);
  const scene = { ...session, async listRoomsForActor(ask: Parameters<SessionClient["listRoomsForActor"]>[0]) {
    const rooms = await session.listRoomsForActor(ask);
    return ask.actorId === director.id ? [...rooms, room("play/director/character:pilot", ["director", "character:pilot"])] : rooms;
  } };
  const mount = async (actor: typeof director) => {
    await act(() => render(<Stage key={actor.id} session={scene} {...{ actor, names, director, author }}
      chat={CHAT} revision={0} table={false} />, root));
    for (let i = 0; i < 3; i++) await act(async () => { await Bun.sleep(0); });
  };
  try {
    expect(session.getSnapshot().rooms.map(r => r.id)).not.toContain("play/director/referee");
    await mount(director);
    expect(root.textContent).toContain("Spot the cut");
    expect(root.textContent).toContain("Private whisper · Members only");
    expect(root.textContent).toContain("Director & Referee");
    expect(page.document.querySelectorAll("select option").map(o => o.textContent)).toEqual(["Referee", "West Pier Pilot"]);
    expect(root.textContent).toContain("In character · Table speech");
    expect(root.textContent).toContain("The ferryman is still out of sight.");
    expect(root.textContent).toContain("Let the fog lift");
    expect(root.textContent).toContain("Complete");
    await mount(author);
    expect(root.textContent).toContain("The second bell");
    expect(root.textContent).not.toContain("Private whisper");
    expect(root.textContent).not.toContain("West Pier Pilot");
    expect(root.textContent).not.toContain("ferryman");
    const child = await session.openChild(author.conversationId);
    const side = child;
    expect(side.getSnapshot().rooms.map(r => r.id)).not.toContain("play/director/referee");
    expect(side.getSnapshot().pendingQuestions).toEqual(session.getSnapshot().pendingQuestions);
    expect(Number(side.getSnapshot().view.conversation.id)).toBe(author.conversationId);
    await side.close();
    const { view, contextInventory } = session.getSnapshot();
    expect(contextInventory.items.map(i => i.entryId)).toEqual(view.entries.map(e => e.id));
    expect(contextInventory.tokens).toBe(contextInventory.items.reduce((sum, item) => sum + item.tokens!, 0));
    expect(contextInventory.items.some(item => item.attachment === "required_read")).toBeTrue();
    expect(view.docs["pi.agent"]).toMatchObject({ model: { modelId: "claude-sonnet-4" } });
  } finally {
    await act(() => render(null, root));
    page.close();
    await session.close();
    await client.close();
  }
});

test("Outline resolves the actual approval and question and sends the selected decision", async () => {
  const client = await connectRphDaemon({ openLink: previewLink });
  const page = openPage();
  try {
    for (const approved of [true, false]) {
      const session = await client.openSession("story-" + approved);
      const sent: boolean[] = [];
      const current = { ...session, answerApproval: (ask: Parameters<SessionClient["answerApproval"]>[0]) => {
        sent.push(ask.approved);
        return session.answerApproval(ask);
      } };
      const draw = () => render(<Outline session={current} snapshot={session.getSnapshot()} />, document.body);
      const off = session.subscribe(draw);
      try {
        await act(draw);
        const press = async (word: string) => {
          const button = page.document.querySelectorAll("button").find(b => b.textContent === word)!;
          await act(() => button.click());
          await act(async () => { await Bun.sleep(1); });
        };
        expect(document.body.textContent).toContain("Which account");
        await press(approved ? "Approve" : "Deny");
        expect(sent).toEqual([approved]);
        expect(session.getSnapshot().pendingApprovals).toHaveLength(0);
        await press("The keeper");
        expect(session.getSnapshot().pendingQuestions).toHaveLength(0);
      } finally { off(); await act(() => render(null, document.body)); await session.close(); }
    }
  } finally { page.close(); await client.close(); }
});

test("Director commands address only the current standing conversation", async () => {
  const calls: unknown[] = [];
  const session = {
    getSnapshot: () => ({ status: "live", actors: [director] }),
    submit: (args: unknown) => calls.push(args),
    abort: (args: unknown) => calls.push(["stop", args]),
    continueRun: (args: unknown) => calls.push(["continue", args]),
  } as unknown as SessionClient;
  for (const op of ["steer", "followUp", "abort", "continueRun"] as const)
    await direct(session, director, op, "Hold the crossing.");
  expect(calls).toEqual([
    { conversationId: 2, text: "Hold the crossing.", whenBusy: "steer" },
    { conversationId: 2, text: "Hold the crossing.", whenBusy: "followUp" },
    ["stop", { conversationId: 2 }], ["continue", { conversationId: 2 }],
  ]);
  expect(() => direct(session, { ...director, conversationId: 3 }, "abort", "")).toThrow("changed");
});

test("structured GM receipts show the roll, signed margin and target", () => {
  const result = trial({ receipt: { trial: { roll: 12, target: 14, margin: -2, outcome: "Miss" } } });
  expect(textOf(expand(<TrialCard result={result!} />))).toContain("12GM trial · MissTarget 14 · Margin -2");
  expect(trial({ receipt: { summary: "12 against 14" } })).toBeUndefined();
  const message = { id: 1, at: 123, roomId: "play/quay", text: JSON.stringify({ trial: result }) };
  for (const actorId of ["gm", "director", "referee"]) expect(ruling({ ...message, actorId })).toEqual(result);
  expect(ruling({ ...message, actorId: "character:pilot" })).toBeUndefined();
});

test("Tabletop waits for a follow, coalesces scene changes and sleeps when hidden", async () => {
  const page = openPage();
  let follow: LiveListener | undefined;
  const reads: string[] = [];
  const client = {
    follow(_chat: string, listener: LiveListener) { follow = listener; return () => { follow = undefined; }; },
    async call(key: string) {
      const part = key.split("/").pop()!;
      reads.push(part);
      if (part === "story") return { current: { scene: "bay" }, timeline: { scene: { items: [
        { id: "bay", fields: { place: "dock" } },
      ] } } };
      if (part === "perceptions") return { turns: [] };
      return { name: "Dock", here: [], features: {} };
    },
  } as unknown as RpeClient;
  function Scene({ active }: { active: boolean }) {
    const revision = useSceneRevision(client, CHAT, active);
    return revision === undefined ? null : <Tabletop chat={CHAT} revision={revision} stage={null} />;
  }
  const mount = (active: boolean) => act(() => render(
    <AppContext.Provider value={{ client } as UiApp}><Scene active={active} /></AppContext.Provider>, document.body));
  const state = { kind: "state", chat: CHAT, seq: 2, at: 1, key: "state", data: {} } as const;
  try {
    await mount(true);
    expect(reads).toHaveLength(0);
    await act(() => follow!.attached!());
    await act(async () => { await Bun.sleep(0); });
    expect(reads).toEqual(["story", ":place"]);
    follow!.events([{ ...state, chat: "elsewhere" }, { chat: CHAT, at: 2, seq: 2, kind: "reply", data: { run: "r", from: 0, text: "A line" } }], null);
    await act(async () => { await Bun.sleep(100); });
    expect(reads).toHaveLength(2);
    follow!.events([{ ...state, seq: 3 }, { ...state, seq: 4 }, { ...state, seq: 4 }], null);
    await act(async () => { await Bun.sleep(100); });
    await act(async () => { await Bun.sleep(0); });
    expect(reads).toHaveLength(4);
    follow!.events([{ ...state, seq: 5 }], null);
    await mount(false);
    expect(follow).toBeUndefined();
    await act(async () => { await Bun.sleep(100); });
    expect(reads).toHaveLength(4);
  } finally { await act(() => render(null, document.body)); page.close(); }
});

test("the tabletop places cast alongside fixtures and reports the perception count", () => {
  const place = { features: { fixtures: [{ name: "Beacon", at: [1, 2] }] },
    here: [{ kind: "person", name: "Ash", zone: "Tower", square: [1, 2] }] } as unknown as PlaceRecord;
  const people = [{ name: "Ash", perceptions: ["bell"] }] as StagePerson[];
  const text = textOf(expand(<MapView table={{ name: "Quay", place, people }} />));
  for (const word of ["Quay", "Beacon", "Ash", "Tower", "1 perception"]) expect(text).toContain(word);
});

test("revisioned drafts filter other turns and review reports only the selected ledger", () => {
  for (const id of ["outline", "reply"]) {
    const draft = { ...room(id), parts: { "old/a": "Yesterday", "new/a": "Today" } };
    const text = textOf(expand(<Draft room={draft} title="Draft" turn="new" />));
    expect(text).toContain("Rev 1");
    expect(text).toContain("Today");
    expect(text).not.toContain("Yesterday");
  }
  const ledger = { state: "settled", message: { kind: "new", text: "Ask about the lamp." },
    usage: { calls: 1, input: 10, output: 20 }, outline: { beats: [{ order: 1, firstLine: "Fog lifts." }] },
    trials: [], parts: [{ order: 1, writerWords: "Ash turned.", releasedAt: 8 }], owed: [] } as unknown as TurnLedgerReply;
  const text = textOf(expand(<Ledger ledger={ledger} open={() => {}} />));
  for (const word of ["Ask about the lamp.", "Fog lifts.", "Released", "Ash turned."]) expect(text).toContain(word);
});

test("job scope is human-readable even when opened outside the chat", () => {
  expect(jobScope(null)).toBe("Global");
  expect(jobScope(CHAT, CHAT)).toBe("Current chat");
  expect(jobScope(CHAT)).toBe("Calder");
  expect(jobScope("40b67f41")).toBe("Another chat");
});

test("evidence joins only its writer’s submission and clears only after acknowledgment", async () => {
  const item = { type: "observation", id: "calder-quay", rev: "14" };
  const pins: Pins = new Map([[1, [item]], [2, [item]]]);
  const reply = Promise.withResolvers<{ id: number; conversationId: number }>();
  let sent = "";
  const writer = withEvidence({ submit({ text }: { text: string }) { sent = text; return reply.promise; } } as RphSessionClient, pins, () => {});
  const input = { conversationId: 1, text: "Check the crossing." };
  const pending = writer.submit(input);
  expect(input.text).toBe("Check the crossing.");
  expect(sent).toBe("Check the crossing.\n[Evidence: Calder Quay · rev 14 · observation/calder-quay]");
  expect(pins.get(1)).toEqual([item]);
  const newer = { ...item, rev: "15" };
  pins.set(1, [item, newer]);
  reply.resolve({ id: 7, conversationId: 1 });
  await pending;
  expect(pins.get(1)).toEqual([newer]);
  expect(pins.get(2)).toEqual([item]);
});

test("only five named people on this stage lead the perspective list", () => {
  const cast = Array.from({ length: 28 }, (_, i) => ({ id: "character:c-" + i, name: "Sailor " + i, conversationId: 10 + i }));
  const actors = [director, author, { ...director, id: "referee" }, ...cast];
  const stage = room("play/harbor", cast.map(a => a.id));
  const people: StagePerson[] = cast.slice(4, 11).map(a => ({ name: a.name, character: a.id.slice(10),
    casting: "principal", perceptions: [], untaken: [], files: [] }));
  const shown = perspectives(actors, stage, people);
  expect(shown.primary).toEqual(cast.slice(4, 9));
  expect(shown.referee?.id).toBe("referee");
  expect(shown.more).toContain(director);
  expect(shown.more).toContain(cast[0]);
  expect([shown.onStage, shown.inWorld, shown.more.length]).toEqual([7, 28, 25]);
  const changing = perspectives(actors, room("play/quay", cast.slice(2, 8).map(a => a.id)), []);
  expect(changing.primary).toEqual(cast.slice(2, 7));
  expect(changing.onStage).toBe(6);
});
