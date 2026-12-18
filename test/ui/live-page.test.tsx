// 4.1.1 PLAN §§2A, 2B, 4. The stage and sidecar share one real Chord
// session. Every room read, post and submission stays with its actor.
import { expect, test } from "bun:test";
import { render } from "preact";
import { act } from "preact/test-utils";
import { connectRphDaemon, type RoomSummary, type SessionClient, type RphSessionClient } from "rp-harness/client";
import type { PlaceRecord, StagePerson, TurnLedgerReply } from "../../src/shared/api";
import { previewLink } from "../../dev/preview/ui/mock-rph";
import { actorDesk, Draft } from "../../src/ui/live/outline";
import { Ledger } from "../../src/ui/live/review";
import { audience, direct, Stage } from "../../src/ui/live/stage";
import { MapView } from "../../src/ui/live/tabletop";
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
  const mount = async (actor: typeof director) => {
    await act(() => render(<Stage key={actor.id} {...{ actor, session, director, author }}
      chat={CHAT} revision={0} table={false} />, root));
    for (let i = 0; i < 3; i++) await act(async () => { await Bun.sleep(0); });
  };
  try {
    expect(session.getSnapshot().rooms.map(r => r.id)).not.toContain("play/director/referee");
    await mount(director);
    expect(root.textContent).toContain("Spot the cut");
    expect(root.textContent).toContain("The ferryman is still out of sight.");
    expect(root.textContent).toContain("Let the fog lift");
    expect(root.textContent).toContain("Complete");
    await mount(author);
    expect(root.textContent).toContain("The second bell");
    expect(root.textContent).not.toContain("Private whisper");
    expect(root.textContent).not.toContain("ferryman");
    const child = await session.openChild(author.conversationId);
    const side = actorDesk(child, author);
    expect(side.getSnapshot().rooms).toEqual([]);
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
