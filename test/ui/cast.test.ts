// The Cast page, read from its view as drawn and from its reads, the sheet's routes standing in as their plan shapes them: every
// character by casting, supporting ones under their group with their ensemble's state; one opened is its sheet, its sections in the
// design's order, a casting's share shown with every other section that holds anything and the rest offered to add; struck entries
// marked struck, memories with their tier, strength and fading, and the mind files a migration carried word for word with whether each is
// filed; a strike and each edit post to their route, show what the cast did, and read the record again; a refusal is shown in RPE's
// words. And the page has its place in both shells and in the web address.

import { describe, expect, test } from "bun:test";
import { h } from "preact";
import type { CastingRow, CastStrikeReply, CharacterReply, DefinitionRun, EntryRow, JobView, PerceptionRecordReply } from "../../src/shared/api";
import { PAGES } from "../../src/ui/page-list";
import { type CastShown, CastView, NO_CAST, readCast } from "../../src/ui/pages/cast";
import { hashOf, routeOfHash } from "../../src/ui/web";
import { askingClient, settle } from "./asking";
import { CARRIED_FILE, CAST, CHAT, MARKUP, ODILE, ODILE_RECORD, TOBIN } from "./records-recorded";
import { banners, elements, expand, press, textOf } from "./vnodes";

/** Where a fixture's run comes from: nothing set, the connection and model the user's default and its own, the provider's own effort. */
const FROM: Pick<DefinitionRun, "from" | "profile"> = { from: { connection: { by: "default" }, model: { by: "connection" }, effort: { by: "provider" } }, profile: null };

function view(shown: Partial<CastShown>, money?: (party: string) => string, session?: (character: string, casting: string, pinned: boolean) => string) {
  const pressed: unknown[] = [];
  const tree = expand(
    h(CastView, {
      shown: { ...NO_CAST, loading: false, ...shown },
      onVoice: (key, definition) => pressed.push(["voice", key, definition]),
      onTurn: turn => pressed.push(["turn", turn]),
      onOpen: (id, at) => pressed.push(at === undefined ? ["open", id] : ["open", id, at]),
      onClose: () => pressed.push("close"),
      onStrike: (ask) => pressed.push(ask),
      onEdit: (edit) => pressed.push(edit),
      onMore: (list, skip) => pressed.push(["more", list, skip]),
      onNewest: () => pressed.push("newest"),
      onDraft: (name, value) => pressed.push(["draft", name, value]),
      onTakeIn: (step, who) => pressed.push(who === undefined ? ["take in", step] : ["take in", step, who]),
      onInOrder: (step, who) => pressed.push(who === undefined ? ["in order", step] : ["in order", step, who]),
      onFind: (words) => pressed.push(["find", words]),
      ...(money === undefined ? {} : { money }),
      ...(session === undefined ? {} : { session }),
    }),
  );
  return { tree, text: textOf(tree), pressed };
}

const section = (tree: unknown, id: string): string => textOf(elements(tree).find((e) => e.props["data-section"] === id)?.props.children);
const entry = (tree: unknown, id: string) => elements(tree).find((e) => e.props["data-entry"] === id);

/** An entry of a record, to stand for what an away principal holds. */
const WHEREABOUTS: EntryRow = { ...(ODILE_RECORD.knowledge.items[0] as EntryRow), id: "away:odile", part: "away", fields: { whereabouts: "At the toll house.", intention: "Wait for the reeve to leave." } };

/** Odile's record with what the base, the sources, the Author's castings, an away principal, the game side and a long list add. */
const RICH: CharacterReply = {
  ...ODILE_RECORD,
  now: { parts: ODILE_RECORD.now.parts, growth: [{ id: "g-1", text: "Distrusts the reeve.", cause: "The toll.", date: "5 Thawmonth" }] },
  sources: [
    { kind: "card", ref: "card-odile", defines: "her looks", created: 1, title: "Odile Holt", state: "changed" },
    { kind: "entry", ref: "e-9", defines: null, created: 2, title: null, state: "gone" },
  ],
  castings: [{ turn: "turn-2", message: 3, imported: false, by: "player", wrote: { as: "principal", pinned: true, line: "Runs the ferry.", why: "She was asked to." } }],
  away: WHEREABOUTS,
  game: { ref: "entity:odile", where: { ".": ["The Ferry", "Thornbury"] }, holds: { items: [{ name: "a ferry pole" }] }, values: { items: [{ key: "coin", value: "12" }] } },
  memories: {
    items: ODILE_RECORD.memories.items.map((m) => (m.id === "mem-1" ? { ...m, fields: { ...m.fields, gist: "The rope." } } : m)),
    total: 60,
    before: 40,
    after: 0,
  },
};

describe("the Cast page", () => {
  test("an empty cast has one empty state without a redundant count", () => {
    const { text } = view({ list: { ...CAST, characters: [] } });
    expect(text).toContain("No character yet");
    expect(text).not.toContain("0 characters");
  });

  test("lists every character with its casting, where its record came from and what it holds, struck counted apart", () => {
    const { tree, text, pressed } = view({ list: CAST });
    expect(text).toContain("Odile Holt");
    expect(text).toContain("principal, pinned by you");
    expect(text).toContain("Runs the ferry, owes nobody.");
    expect(text).toContain("Imported · Played on RPE · mind 1 (1 struck) · memories 2 · knowledge 1 · perceptions 1 · carried mind files 2 (1 filed) · 1 perception the agent that plays it has not taken in, the oldest of message 4 (2 turns ago) · never dreamt");
    expect(text).toContain("Tobin Reede");
    expect(text).toContain("not cast");
    expect(text).toContain("nothing written yet");
    const hit = elements(tree).find((e) => e.props["data-character"] === ODILE.id);
    (hit?.props.onClick as () => void)();
    expect(pressed).toEqual([["open", ODILE.id]]);
  });

  test("a principal opened shows what waits for its own agent, and a press that asks first, saying what it runs and on which connection, then starts it", () => {
    const opened = { list: CAST, open: ODILE.id, character: ODILE_RECORD };
    const first = view(opened);
    expect(section(first.tree, "waits")).toContain("1 perception the agent that plays it has not taken in, the oldest of message 4 (2 turns ago) · never dreamt");
    press(first.tree, "Have its agent take them in now");
    expect(first.pressed).toEqual([["take in", "ask"]]);

    const asked = view({ ...opened, takeIn: { who: ["Odile Holt"], stage: "asked", runsOn: { connection: { id: "conn-1", name: "Ferry deep" }, model: "model-a", effort: null, sent: null, ...FROM }, jobs: [], refused: [], problem: null } });
    expect(section(asked.tree, "waits")).toContain("This starts a job of yours: the character definition, playing Odile Holt, on connection Ferry deep, model model-a. Its agent is given the 1 perception it has not taken in and writes from them; what it writes counts from the next turn.");
    press(asked.tree, "Start it");
    press(asked.tree, "Not now");
    expect(asked.pressed).toEqual([["take in", "go"], ["take in", "cancel"]]);

    // No connection resolves for the definition: it is said, and Start it is not live.
    const none = view({ ...opened, takeIn: { who: ["Odile Holt"], stage: "asked", runsOn: { connection: null, model: null, effort: null, sent: null, ...FROM }, jobs: [], refused: [], problem: null } });
    expect(section(none.tree, "waits")).toContain("on no connection: none resolves for it in this chat, so it will not start.");
    expect(elements(none.tree).find((e) => e.type === "button" && textOf(e.props.children) === "Start it")?.props.disabled).toBe(true);

    // Read at an earlier turn, there is no press.
    expect(elements(view({ ...opened, at: "turn-3" }).tree).some((e) => e.type === "button" && textOf(e.props.children) === "Have its agent take them in now")).toBe(false);
  });

  test("the list says which principals hold perceptions not taken in and how large they are, and one press starts a job for each: it asks first, naming each with its size, then says what was started and what was not", () => {
    // Two principals hold something: one a backlog its agent takes in as two batches.
    const principal = { as: "principal" as const, pinned: false, line: null };
    const list = {
      ...CAST,
      characters: CAST.characters.map((m, at) => ({ ...m, casting: m.casting ?? principal, waits: { ...m.waits, played: true, own: true, ...(at === 0 ? { perceptions: 412, tokens: 41000, batches: 2 } : { perceptions: 3, tokens: 900, batches: 1 }) } })),
    };
    const [first, second] = list.characters.map((m) => m.name) as [string, string];
    const shown = view({ list });
    expect(section(shown.tree, "waits-all")).toContain("2 characters hold 415 perceptions their own sessions have not taken in, about 41,900 tokens.");
    press(shown.tree, "Have their agents take them in now");
    expect(shown.pressed).toEqual([["take in", "ask", [first, second]]]);

    const runsOn = { connection: { id: "conn-1", name: "Ferry deep" }, model: "model-a", effort: null, sent: null, ...FROM };
    const asked = view({ list, takeIn: { who: [first, second], stage: "asked", runsOn, jobs: [], refused: [], problem: null } });
    const words = section(asked.tree, "waits-all");
    expect(words).toContain("This starts 2 jobs of yours, one for each character: the character definition, playing it, on connection Ferry deep, model model-a.");
    expect(words).toContain(`${first}: 412 perceptions, about 41,000 tokens, which its agent hands to instances of itself in 2 batches`);
    expect(words).toContain(`${second}: 3 perceptions, about 900 tokens`);
    press(asked.tree, "Start them");
    expect(asked.pressed).toEqual([["take in", "go"]]);

    // One started and one not: both are said, the one not started with why.
    const job = { id: "job-7" } as JobView;
    const done = view({ list, takeIn: { who: [first, second], stage: "started", runsOn: null, jobs: [{ character: first, job }], refused: [{ character: second, why: "Jobs are switched off." }], problem: null } });
    expect(banners(done.tree).map((b) => b.title)).toEqual(["Job job-7 started", "Not started for everyone"]);
    expect(section(done.tree, "waits-all")).toContain(`${second}: Jobs are switched off.`);

    // None its own session plays holds anything: the list shows no such section.
    const quiet = view({ list: { ...CAST, characters: CAST.characters.map((m, at) => ({ ...m, casting: at === 0 ? null : m.casting, waits: { ...m.waits, perceptions: at === 0 ? 5 : 0, ...(at === 0 ? { played: false, own: false } : {}) } })) } });
    expect(elements(quiet.tree).some((e) => e.props["data-section"] === "waits-all")).toBe(false);
  });

  test("what waits on a sheet: the oldest perception's message and age where any wait; with none, a principal's last dream joins the counts; one who is no principal is said so above them", () => {
    const sheet = (member: typeof ODILE): string[] => {
      const { tree } = view({ list: { ...CAST, characters: [member, TOBIN] }, open: member.id, character: { ...ODILE_RECORD, character: member } });
      return elements(tree)
        .filter((e) => e.props["data-waits"] !== undefined || e.props["data-record-waits"] !== undefined)
        .map((e) => textOf(e.props.children));
    };
    const none = { ...ODILE.waits, perceptions: 0, since: null, turns: 0 };
    expect(section(view({ list: CAST, open: ODILE.id, character: ODILE_RECORD }).tree, "waits").startsWith("What waits on its record")).toBe(true);
    // A principal with a perception waiting.
    expect(sheet(ODILE)).toEqual(["1 perception the agent that plays it has not taken in, the oldest of message 4 (2 turns ago) · never dreamt", "1 perception not taken in, 1 carried file not filed · 2 on its mind, 40 tokens"]);
    // A principal with none and one carried file: one line, the dream after the counts.
    expect(sheet({ ...ODILE, waits: { ...none, dreamt: { message: 6, date: "4 Thawmonth" } } })).toEqual(["0 perceptions not taken in, 1 carried file not filed · 2 on its mind, 40 tokens · last dreamt at message 6, 4 Thawmonth"]);
    // A supporting member of a group, and an extra, with none.
    const member = { ...ODILE, casting: { as: "supporting" as const, pinned: false, line: null, group: "The Ferry" }, waits: { ...none, files: [], own: false } };
    expect(sheet(member)).toEqual(["No session of its own plays it, and it holds no perception that has not been taken in.", "0 perceptions not taken in, 0 carried files not filed · 2 on its mind, 40 tokens"]);
    expect(sheet({ ...member, casting: { as: "extra" as const, pinned: false, line: "A fisher." }, waits: { ...member.waits, played: false } })).toEqual(["No session of its own plays it, and it holds no perception that has not been taken in.", "0 perceptions not taken in, 0 carried files not filed · 2 on its mind, 40 tokens"]);
    // In the list, a principal with none reads so.
    expect(view({ list: { ...CAST, characters: [{ ...ODILE, waits: none }] } }).text).toContain(" · no perception waits to be taken in · never dreamt");
  });

  test("an opened character a session plays shows what waits on its record and Put in order with its help; the press asks first, then says what was started; the take-in press is for one a session of its own plays", () => {
    const opened = { list: CAST, open: ODILE.id, character: ODILE_RECORD };
    const first = view(opened);
    expect(section(first.tree, "waits")).toContain("1 perception not taken in, 1 carried file not filed · 2 on its mind, 40 tokens");
    expect(section(first.tree, "waits")).toContain("The agent that plays this character takes in what it has perceived and not taken in, files what an earlier build left with it into its memories and what it feels for people, and goes through everything on its mind: what is live stays, what happened is kept as a memory, what is settled comes off. Nothing it lived is lost, and the files stay on its record. This runs as a job on your account.");
    press(first.tree, "Put in order");
    expect(first.pressed).toEqual([["in order", "ask"]]);

    const asked = view({ ...opened, inOrder: { who: [ODILE.id], stage: "asked", jobs: [], refused: [], problem: null } });
    expect(section(asked.tree, "waits")).toContain("This starts a job of yours, in which the agent that plays Odile Holt puts Odile Holt's record in order. It spends on your account, and what it writes counts from the next turn.");
    press(asked.tree, "Start it");
    press(asked.tree, "Not now");
    expect(asked.pressed).toEqual([["in order", "go"], ["in order", "cancel"]]);

    const started = view({ ...opened, inOrder: { who: [ODILE.id], stage: "started", jobs: [{ character: "Odile Holt", job: { id: "job-9" } as JobView }], refused: [], problem: null } });
    expect(banners(started.tree).map((b) => b.title)).toEqual(["Job job-9 started"]);
    expect(section(started.tree, "waits")).toContain("The agent that plays it puts its record in order; the Jobs page follows the job. What it writes counts from the next turn.");
    const refused = view({ ...opened, inOrder: { who: [ODILE.id], stage: "refused", jobs: [], refused: [{ character: "Odile Holt", why: "Nothing waits for Odile Holt." }], problem: null } });
    expect(banners(refused.tree).map((b) => b.title)).toEqual(["No job was started"]);
    expect(section(refused.tree, "waits")).toContain("Nothing waits for Odile Holt.");

    // A supporting character in a group: Put in order, and no take-in press of its own. With no size at hand, the mind's count alone.
    const member = { ...ODILE, casting: { as: "supporting" as const, pinned: false, line: null, group: "The Ferry" }, waits: { ...ODILE.waits, own: false, mind: { count: 2, whole: true, grown: false } } };
    const supporting = view({ list: { ...CAST, characters: [member, TOBIN] }, open: ODILE.id, character: { ...ODILE_RECORD, character: member } });
    expect(section(supporting.tree, "waits")).toContain("1 perception not taken in, 1 carried file not filed · 2 on its mind");
    expect(section(supporting.tree, "waits")).not.toContain("2 on its mind,");
    const buttons = elements(supporting.tree).filter((e) => e.type === "button").map((e) => textOf(e.props.children));
    expect([buttons.includes("Put in order"), buttons.includes("Have its agent take them in now")]).toEqual([true, false]);
    // A supporting character in no group: a session of its own plays it, and both presses are its own.
    const alone = { ...ODILE, casting: { as: "supporting" as const, pinned: false, line: null }, waits: { ...ODILE.waits, played: true, own: true } };
    const own = view({ list: { ...CAST, characters: [alone, TOBIN] }, open: ODILE.id, character: { ...ODILE_RECORD, character: alone } });
    const presses = elements(own.tree).filter((e) => e.type === "button").map((e) => textOf(e.props.children));
    expect([presses.includes("Put in order"), presses.includes("Have its agent take them in now")]).toEqual([true, true]);
    // No session plays it: neither press.
    const unplayed = view({ list: CAST, open: TOBIN.id, character: { ...ODILE_RECORD, character: TOBIN } });
    expect(elements(unplayed.tree).some((e) => e.type === "button" && ["Put in order", "Have its agent take them in now"].includes(textOf(e.props.children)))).toBe(false);
  });

  test("at the head of the list, the characters a session plays with something waiting are counted, and one press puts every record in order: it asks first, naming each with what waits, then says what was started and what was not", () => {
    const shown = view({ list: CAST });
    expect(section(shown.tree, "in-order-all")).toContain("1 character has something waiting.");
    expect(section(shown.tree, "in-order-all")).toContain("Starts a job for each character with something waiting: perceptions not taken in, carried files not filed, or a mind that has grown.");
    press(shown.tree, "Put every record in order");
    expect(shown.pressed).toEqual([["in order", "ask", [ODILE.id]]]);

    const asked = view({ list: CAST, inOrder: { who: [ODILE.id], stage: "asked", jobs: [], refused: [], problem: null } });
    const words = section(asked.tree, "in-order-all");
    expect(words).toContain("This starts jobs of yours that put these records in order, one for each character with a session of its own and one for each group's members together. They spend on your account, and what they write counts from the next turn.");
    expect(words).toContain(`${ODILE.name}: 1 perception not taken in, 1 carried file not filed · 2 on its mind, 40 tokens`);
    press(asked.tree, "Start them");
    expect(asked.pressed).toEqual([["in order", "go"]]);

    const two = { ...TOBIN, waits: { ...TOBIN.waits, played: true, inOrder: true, files: ["core.md", "now.md"] } };
    const list = { ...CAST, characters: [ODILE, two] };
    const done = view({ list, inOrder: { who: [ODILE.id, two.id], stage: "started", jobs: [{ character: ODILE.name, job: { id: "job-7" } as JobView }, { character: two.name, job: { id: "job-8" } as JobView }], refused: [], problem: null } });
    expect(banners(done.tree).map((b) => b.title)).toEqual(["2 jobs started"]);
    expect(section(done.tree, "in-order-all")).toContain(`These records are being put in order: ${ODILE.name} (job job-7), ${two.name} (job job-8); the Jobs page follows the jobs. What is written counts from the next turn.`);
    const partly = view({ list, inOrder: { who: [ODILE.id, two.id], stage: "started", jobs: [{ character: ODILE.name, job: { id: "job-7" } as JobView }], refused: [{ character: two.name, why: "Jobs are switched off." }], problem: null } });
    expect(banners(partly.tree).map((b) => b.title)).toEqual(["Job job-7 started", "Not started for everyone"]);
    expect(section(partly.tree, "in-order-all")).toContain(`${two.name}: Jobs are switched off.`);

    // Nobody a session plays has anything waiting: no such section.
    const quiet = view({ list: { ...CAST, characters: CAST.characters.map((m) => ({ ...m, waits: { ...m.waits, inOrder: false } })) } });
    expect(elements(quiet.tree).some((e) => e.props["data-section"] === "in-order-all")).toBe(false);
  });

  test("one character opened shows its whole record: the base in force and its earlier versions, memories with tier, strength and fading, struck entries as struck, and every carried mind file word for word with its filed mark", () => {
    const { tree, text } = view({ list: CAST, open: ODILE.id, character: ODILE_RECORD });
    expect(section(tree, "who")).toContain("A ferrywoman who keeps the crossing open, toll or no toll.");
    expect(section(tree, "who")).toContain("Earlier versions (1)");
    const memories = section(tree, "remembers");
    expect(memories).toContain("long term");
    expect(memories).toContain("strength 0.21");
    expect(memories).toContain("faint");
    expect(memories).toContain("top of mind");
    expect(memories).toContain("3 Thawmonth");
    // The struck entry is there, marked, with the way to take its strike back; the standing one can be struck.
    const struck = entry(tree, "mind-2");
    expect(struck?.props["data-struck"]).toBe("true");
    expect(textOf(struck?.props.children)).toContain("Tired of the reeve.");
    expect(textOf(struck?.props.children)).toContain("Take back the strike");
    expect(textOf(entry(tree, "mind-1")?.props.children)).toContain("Strike");
    // Words that look like markup are the text they are.
    expect(text).toContain(MARKUP);
    expect(elements(tree).some((e) => e.type === "b")).toBe(false);
    const files = section(tree, "notes");
    expect(files).toContain("Imported mind files (2)");
    expect(files).toContain("core.md");
    expect(files).toContain("not filed yet");
    expect(elements(entry(tree, "file-1")?.props.children).find((e) => e.type === "pre")?.props.children).toBe(CARRIED_FILE);
    expect(textOf(entry(tree, "file-1")?.props.children)).toContain("filed");
    expect(section(tree, "knows")).toContain("Perceived at Message 10");
    expect(section(tree, "castings")).toContain("Message 3 · Imported");
    expect(section(tree, "lore")).toContain("Odile Holt");
    expect(elements(tree).some((e) => e.type === "input" && e.props.value === "her looks and her trade")).toBe(true);
  });

  test("what an earlier build holds that the character knows is listed after its entries, marked carried with what that means, with nothing to strike", () => {
    const record: CharacterReply = { ...ODILE_RECORD, knowledge: { ...ODILE_RECORD.knowledge, carried: [{ carried: true, fields: { text: "Tobin owes the ferry a season.", learned: "told", told_by: "Tobin", belief: "true", sure: 0.8 }, date: "2 Thawmonth" }] } };
    const { tree } = view({ list: CAST, open: ODILE.id, character: record });
    const list = elements(tree).find((e) => e.props["data-list"] === "knowledge");
    const items = elements(list?.props.children).filter((e) => e.type === "li");
    expect(items.map((e) => e.props["data-entry"] ?? (e.props["data-carried"] === "true" ? "carried" : null))).toEqual(["know-1", "carried"]);
    const carried = items[1];
    expect(textOf(carried?.props.children)).toContain("knowledge, 2 Thawmonth");
    expect(textOf(carried?.props.children)).toContain("Tobin owes the ferry a season.");
    expect(textOf(carried?.props.children)).not.toContain("Strike");
    const badge = elements(carried?.props.children).find((e) => textOf(e.props.children) === "carried");
    expect(badge?.props.title).toBe("Recorded by an earlier build. It becomes an entry of its own, which you can change or strike, once this character's record is put in order.");
    // A character whose only knowledge is carried still shows what it knows.
    const only: CharacterReply = { ...record, knowledge: { ...record.knowledge, items: [], total: 0 }, perceptions: { ...record.perceptions, items: [], total: 0 } };
    expect(section(view({ list: CAST, open: ODILE.id, character: only }).tree, "knows")).toContain("Tobin owes the ferry a season.");
  });

  test("Strike sends the entry and which; what the cast did comes back in its own terms, and a refusal in RPE's words", () => {
    const opened = view({ list: CAST, open: ODILE.id, character: ODILE_RECORD });
    press(entry(opened.tree, "mind-1"), "Strike");
    press(entry(opened.tree, "mind-2"), "Take back the strike");
    expect(opened.pressed).toEqual([
      { id: "mind-1", struck: true },
      { id: "mind-2", struck: false },
    ]);
    const answer: CastStrikeReply = { changed: true, entry: ODILE_RECORD.perceptions.items[0] as CastStrikeReply["entry"], alsoStruck: ["know-1"], letGo: ["fact-toll"], alsoStood: [], heldAgain: [], notes: ["No one else holds it."] };
    expect(banners(view({ open: ODILE.id, character: ODILE_RECORD, struck: { ask: { id: "perc-1", struck: true }, answer } }).tree)).toEqual([
      { title: "Struck", text: "StruckStruck with it, the knowledge it gave: know-1.Secrets it no longer holds: fact-toll.No one else holds it." },
    ]);
    // Its strike taken back: the knowledge it struck stands again, and the secrets it gives are held again.
    const back: CastStrikeReply = { ...answer, alsoStruck: [], letGo: [], alsoStood: ["know-1"], heldAgain: ["fact-toll"], notes: [] };
    expect(banners(view({ open: ODILE.id, character: ODILE_RECORD, struck: { ask: { id: "perc-1", struck: false }, answer: back } }).tree)).toEqual([
      { title: "Its strike was taken back", text: "Its strike was taken backStanding again with it, the knowledge its strike struck: know-1.Secrets it holds again: fact-toll." },
    ]);
    expect(banners(view({ open: ODILE.id, character: ODILE_RECORD, struck: { ask: { id: "perc-1", struck: false }, answer: { ...back, changed: false, alsoStood: [], heldAgain: [] } } }).tree)[0]?.title).toBe("Nothing changed: it already stood so");
    expect(banners(view({ open: ODILE.id, character: ODILE_RECORD, strikeProblem: "A turn of this chat is running; strike it once it ends." }).tree)).toEqual([
      { title: "Not done", text: "Not doneA turn of this chat is running; strike it once it ends." },
    ]);
  });

  test("an opened record shows with what a strike let go, and nothing asks to be opened first", () => {
    const answer: CastStrikeReply = { changed: true, entry: ODILE_RECORD.perceptions.items[0] as CastStrikeReply["entry"], alsoStruck: ["know-1"], letGo: ["fact-toll"], alsoStood: [], heldAgain: [], notes: [] };
    const shown = view({ list: CAST, open: ODILE.id, character: ODILE_RECORD, struck: { ask: { id: "perc-1", struck: true }, answer } });
    expect(shown.text).toContain("Tired of the reeve.");
    expect(shown.text).toContain("Secrets it no longer holds: fact-toll.");
    expect(banners(shown.tree).map((b) => b.title)).not.toContain("Spoilers are hidden");
  });

  test("it reads the cast, then the character opened; a strike posts to the route and reads both again; a refusal is kept apart; what comes back once the page has left is let go", async () => {
    const { client, asked } = askingClient();
    const shown: CastShown[] = [];
    const reader = readCast(client, CHAT, (s) => shown.push(s));
    expect(asked.map((a) => a.key)).toEqual(["GET /api/v1/chats/:chat/cast"]);
    asked[0]?.answer(CAST);
    await settle();
    reader.open(ODILE.id);
    expect(asked[1]).toMatchObject({ key: "GET /api/v1/chats/:chat/cast/:character", params: { chat: CHAT, character: ODILE.id } });
    asked[1]?.answer(ODILE_RECORD);
    await settle();
    expect(shown.at(-1)).toMatchObject({ list: CAST, open: ODILE.id, character: ODILE_RECORD });

    reader.strike({ id: "perc-1", struck: true });
    expect(shown.at(-1)?.striking).toBe("perc-1");
    // The character's open also asked who was on stage in the latest turns, for a perception to be written.
    expect(asked[2]).toMatchObject({ key: "GET /api/v1/chats/:chat/perceptions", query: { count: 12 } });
    expect(asked[3]).toMatchObject({ key: "POST /api/v1/chats/:chat/cast/:character/strike", params: { chat: CHAT, character: ODILE.id }, body: { id: "perc-1", struck: true } });
    const answer: CastStrikeReply = { changed: true, entry: { ...(ODILE_RECORD.perceptions.items[0] as CastStrikeReply["entry"]), struck: true }, alsoStruck: ["know-1"], letGo: [], alsoStood: [], heldAgain: [], notes: [] };
    asked[3]?.answer(answer);
    await settle();
    expect(shown.at(-1)).toMatchObject({ striking: null, struck: { ask: { id: "perc-1", struck: true }, answer } });
    expect(asked.slice(4).map((a) => a.key)).toEqual(["GET /api/v1/chats/:chat/cast", "GET /api/v1/chats/:chat/cast/:character"]);

    reader.strike({ id: "mind-1", struck: true });
    asked[6]?.fail(new Error("A turn of this chat is running; strike it once it ends."));
    await settle();
    expect(shown.at(-1)).toMatchObject({ striking: null, strikeProblem: "A turn of this chat is running; strike it once it ends." });

    const count = shown.length;
    reader.stop();
    asked[4]?.answer(CAST);
    await settle();
    expect(shown.length).toBe(count);
  });

  test("a character's record that comes back after another was opened is let go", async () => {
    const { client, asked } = askingClient();
    const shown: CastShown[] = [];
    const reader = readCast(client, CHAT, (s) => shown.push(s));
    reader.open(ODILE.id);
    reader.open("char-tobin");
    asked[1]?.answer(ODILE_RECORD);
    await settle();
    expect(shown.at(-1)).toMatchObject({ open: "char-tobin", character: null });
  });

  test("a take-in that started a job reads the cast and the open character again, so what the job has in hand no longer shows as waiting; one that started none reads nothing again", async () => {
    const { client, asked } = askingClient();
    const shown: CastShown[] = [];
    const reader = readCast(client, CHAT, (s) => shown.push(s));
    asked[0]?.answer(CAST);
    await settle();
    reader.open(ODILE.id);
    asked[1]?.answer(ODILE_RECORD);
    await settle();
    const start = async (answer: { jobs: { character: string; job: JobView }[]; refused: { character: string; why: string }[] }): Promise<string[]> => {
      const before = asked.length;
      reader.takeIn("ask");
      asked.at(-1)?.answer({ chat: CHAT, agents: [{ name: "character", runsOn: { connection: { id: "conn-1", name: "Ferry deep" }, model: "model-a", effort: null, sent: null, ...FROM } }] });
      await settle();
      reader.takeIn("go");
      const post = asked.at(-1);
      expect(post).toMatchObject({ key: "POST /api/v1/chats/:chat/jobs/take-in", body: { characters: [ODILE.name] } });
      post?.answer(answer);
      await settle();
      return asked.slice(before + 2).map((a) => a.key);
    };
    expect(await start({ jobs: [{ character: ODILE.name, job: { id: "job-7" } as JobView }], refused: [] })).toEqual(["GET /api/v1/chats/:chat/cast", "GET /api/v1/chats/:chat/cast/:character"]);
    expect(shown.at(-1)?.takeIn).toMatchObject({ stage: "started", jobs: [{ character: ODILE.name }] });
    expect(await start({ jobs: [], refused: [{ character: ODILE.name, why: "Her own agent is at work already in job job-7." }] })).toEqual([]);
    expect(shown.at(-1)?.takeIn).toMatchObject({ stage: "refused", refused: [{ why: "Her own agent is at work already in job job-7." }] });
  });

  test("Put in order posts to the take-in route for in-order with the ids of the characters asked for, then reads the cast and the open character again; one that started none reads nothing again", async () => {
    const { client, asked } = askingClient();
    const shown: CastShown[] = [];
    const reader = readCast(client, CHAT, (s) => shown.push(s));
    asked[0]?.answer(CAST);
    await settle();
    reader.open(ODILE.id);
    asked[1]?.answer(ODILE_RECORD);
    await settle();
    const start = async (answer: { jobs: { character: string; job: JobView }[]; refused: { character: string; why: string }[] }): Promise<string[]> => {
      const before = asked.length;
      reader.inOrder("ask");
      expect(asked.length).toBe(before);
      reader.inOrder("go");
      const post = asked.at(-1);
      expect(post).toMatchObject({ key: "POST /api/v1/chats/:chat/jobs/take-in", body: { characters: [ODILE.id], for: "in-order" } });
      post?.answer(answer);
      await settle();
      return asked.slice(before + 1).map((a) => a.key);
    };
    expect(await start({ jobs: [{ character: ODILE.name, job: { id: "job-7" } as JobView }], refused: [] })).toEqual(["GET /api/v1/chats/:chat/cast", "GET /api/v1/chats/:chat/cast/:character"]);
    expect(shown.at(-1)?.inOrder).toMatchObject({ stage: "started", jobs: [{ character: ODILE.name }] });
    expect(await start({ jobs: [], refused: [{ character: ODILE.name, why: "Nothing waits." }] })).toEqual([]);
    expect(shown.at(-1)?.inOrder).toMatchObject({ stage: "refused", refused: [{ why: "Nothing waits." }] });
  });

  test("the base shows the growth laid over it, each source its title and how it stands against the base, an away principal where it is and what it means to do, its game side, its castings in words, its memories by tier and its mind by kind", () => {
    const { tree, text } = view({ list: CAST, open: ODILE.id, character: RICH });
    expect(section(tree, "who")).toContain("Growth laid over it");
    expect(section(tree, "who")).toContain("Distrusts the reeve.");
    expect(section(tree, "who")).toContain("because The toll.");
    const sources = elements(tree).filter((e) => typeof e.props["data-source"] === "string");
    expect(sources.map((s) => [s.props["data-source"], s.props["data-state"]])).toEqual([
      ["card:card-odile", "changed"],
      ["entry:e-9", "gone"],
    ]);
    expect(section(tree, "lore")).toContain("changed since the base was drawn");
    expect(section(tree, "lore")).toContain("Odile Holt");
    expect(section(tree, "lore")).not.toContain("card-odile");
    expect(section(tree, "lore")).toContain("e-9");
    expect(section(tree, "lore")).toContain("gone from Lumiverse");
    expect(section(tree, "owns")).toContain("At the toll house.");
    expect(section(tree, "owns")).toContain("Wait for the reeve to leave.");
    expect(section(tree, "owns")).toContain("The Ferry › Thornbury");
    expect(section(tree, "owns")).toContain("a ferry pole");
    expect(section(tree, "casting")).toContain("principal, pinned by you, “Runs the ferry.”, because She was asked to.");
    expect(elements(tree).some((e) => e.props["data-tier"] === "top")).toBe(true);
    expect(elements(tree).some((e) => e.props["data-kind"] === "want")).toBe(true);
    // A faint memory is shown as its gist.
    expect(text).toContain("The rope.");
  });

  test("a list the record holds more of is read further back a page at a time", () => {
    const { tree, pressed } = view({ list: CAST, open: ODILE.id, character: RICH, skips: { memories: 20 } });
    expect(section(tree, "remembers")).toContain("40 entries of the 60 the record holds are not shown here.");
    press(tree, "Earlier ones");
    press(tree, "Later ones");
    expect(pressed).toEqual([
      ["more", "memories", 40],
      ["more", "memories", 0],
    ]);
  });

  test("setting a casting with its group and parking, redrawing the base, writing how they look and lines of their own, binding a source, naming the person, writing a perception and keeping, changing or taking away a note each send their edit with what is typed", () => {
    const stage: PerceptionRecordReply = { chat: CHAT, turns: [{ turn: "turn-9", message: 12, carried: false, read: "scene", people: [{ name: "Odile Holt", character: ODILE.id, casting: "principal", perceptions: [], untaken: [], files: [] }] }] };
    const note: EntryRow = { ...(ODILE_RECORD.knowledge.items[0] as EntryRow), id: "n-1", part: "note", fields: { text: "Owes the miller.", about: "money" } };
    const drafts = {
      "casting.as": "extra",
      "casting.pin": true,
      "casting.group": "The Ferry",
      "casting.parked": true,
      "base.part.seed": "soul",
      "base.text.soul": "Wants the crossing quiet.",
      "base.text.appearance": "Broad hands, a tarred coat.",
      "base.part.inner_voice": "lines",
      "base.text.lines": "“Toll's a copper, and the river's free.”",
      "source.kind": "entry",
      "source.ref": "e-1",
      "source.defines": "her voice",
      person: "Tam",
      "perception.turn-9": "She saw him pay in copper.",
      "note.text": "Never crosses after dark.",
      "note.about": "habits",
      "note.text.n-1": "Owes the miller two coppers.",
    };
    const { tree, pressed } = view({ list: CAST, open: ODILE.id, character: { ...RICH, notes: { items: [note], total: 1, before: 0, after: 0 } }, stage, drafts });
    const within = (id: string) => elements(tree).find((e) => e.props["data-section"] === id);
    press(tree, "Set casting");
    for (const id of ["who", "looks", "speaks"]) press(within(id), "Save as the next version");
    for (const words of ["Bind it", "Say who", "Write it", "Keep the note", "Change it"]) press(tree, words);
    press(elements(tree).find((e) => e.props["data-note"] === "n-1"), "Take it away");
    expect(pressed).toEqual([
      { what: "casting", body: { as: "extra", pin: true, line: "Runs the ferry, owes nobody.", group: "The Ferry" } },
      { what: "base", body: { soul: "Wants the crossing quiet." } },
      { what: "base", body: { appearance: "Broad hands, a tarred coat." } },
      { what: "base", body: { lines: "“Toll's a copper, and the river's free.”" } },
      { what: "sources", body: { kind: "entry", ref: "e-1", defines: "her voice" } },
      { what: "person", body: { person: "Tam" } },
      { what: "perception", body: { turn: "turn-9", content: "She saw him pay in copper." } },
      { what: "note", body: { text: "Never crosses after dark.", about: "habits" } },
      { what: "note", body: { id: "n-1", text: "Owes the miller two coppers." } },
      { what: "note", body: { id: "n-1", drop: true } },
    ]);
    expect(section(tree, "notes")).toContain("about money");
    // The turn it has no perception of is listed, and the character can be seen as it stood then.
    expect(section(tree, "knows")).toContain("Message 12");
    press(tree, "See it as it stood then");
    expect(pressed.at(-1)).toEqual(["open", ODILE.id, "turn-9"]);
  });

  test("a turn joined to another is shown at the turn it joined, and said so, with the way back to the newest", () => {
    const { tree, text, pressed } = view({ list: CAST, open: ODILE.id, character: RICH, at: "turn-9", joined: { turn: "turn-8", joined: "turn-9" } });
    expect(text).toContain("Turn turn-8 was joined to turn turn-9, so the record is shown at turn turn-9.");
    press(tree, "Back to the newest");
    expect(pressed).toEqual(["newest"]);
  });

  test("an edit posts to its route and reads the record again, and what comes of it is said; a turn asked for that was joined is read as the turn it joined; a list read further back stays there", async () => {
    const { client, asked } = askingClient();
    const shown: CastShown[] = [];
    const reader = readCast(client, CHAT, (s) => shown.push(s));
    asked[0]?.answer(CAST);
    await settle();
    reader.open(ODILE.id, "turn-8");
    expect(asked[1]).toMatchObject({ key: "GET /api/v1/chats/:chat/cast/:character", query: { turn: "turn-8" } });
    asked[1]?.answer({ joined: { turn: "turn-8", joined: "turn-9" } });
    await settle();
    expect(shown.at(-1)).toMatchObject({ at: "turn-9", joined: { turn: "turn-8", joined: "turn-9" } });
    expect(asked[3]).toMatchObject({ key: "GET /api/v1/chats/:chat/cast/:character", query: { turn: "turn-9" } });
    asked[3]?.answer(RICH);
    await settle();
    expect(shown.at(-1)?.character).toEqual(RICH);

    reader.more("memories", 20);
    expect(asked[4]).toMatchObject({ key: "GET /api/v1/chats/:chat/cast/:character", query: { turn: "turn-9", part: "memories", skip: 20 } });
    asked[4]?.answer({ ...RICH, memories: { ...RICH.memories, before: 20, after: 20 } });
    await settle();
    expect(shown.at(-1)?.character?.memories).toMatchObject({ before: 20, after: 20 });

    reader.draft("person", "Tam");
    expect(shown.at(-1)?.drafts).toEqual({ person: "Tam" });
    reader.edit({ what: "person", body: { person: "Tam" } });
    expect(shown.at(-1)?.editing).toBe("person");
    expect(asked[5]).toMatchObject({ key: "POST /api/v1/chats/:chat/cast/:character/person", params: { chat: CHAT, character: ODILE.id }, body: { person: "Tam" } });
    asked[5]?.answer({ changed: true, character: ODILE, notes: [] });
    await settle();
    expect(shown.at(-1)).toMatchObject({ editing: null, edited: { edit: "person", changed: true, notes: [] }, drafts: {} });
    // The cast, the character (still at turn-9 and still read further back) and who was on stage, read again.
    expect(asked.slice(6).map((a) => a.key)).toEqual(["GET /api/v1/chats/:chat/cast", "GET /api/v1/chats/:chat/cast/:character", "GET /api/v1/chats/:chat/perceptions"]);

    reader.edit({ what: "casting", body: { as: "extra", pin: false } });
    asked[9]?.fail(new Error("Odile has no casting to pin."));
    await settle();
    expect(shown.at(-1)).toMatchObject({ editing: null, editProblem: "Odile has no casting to pin." });
  });

  test("Cast is a chat's page in both shells, behind More on a narrow bar, with its own address", () => {
    const cast = PAGES.find((n) => n.id === "cast");
    expect(cast).toMatchObject({ shells: ["web", "drawer"], needsChat: true, often: false });
    expect(routeOfHash(hashOf({ page: "cast", chat: CHAT }))).toEqual({ page: "cast", chat: CHAT });
  });

  test("a character's Money: the world's person's money where it is one, and a plain line where it is none", () => {
    const asked: string[] = [];
    const money = (party: string) => {
      asked.push(party);
      return `the money of ${party}`;
    };
    const none = view({ list: CAST, open: ODILE.id, character: { ...ODILE_RECORD, character: { ...ODILE_RECORD.character, person: null } } }, money);
    expect(section(none.tree, "owns")).toContain("is none of the world's people yet, so no money is kept for them");
    expect(asked).toEqual([]);
    const resolved = view({ list: CAST, open: ODILE.id, character: { ...RICH, character: { ...RICH.character, person: null } } }, money);
    expect(section(resolved.tree, "owns")).toContain("a ferry pole");
    expect(section(resolved.tree, "owns")).not.toContain("no money is kept");
    const one = view({ list: CAST, open: ODILE.id, character: { ...ODILE_RECORD, character: { ...ODILE_RECORD.character, person: "odile_holt" } } }, money);
    expect(textOf(elements(one.tree).find((e) => e.props["data-money"] === true)?.props.children)).toBe("Moneythe money of odile_holt");
    expect(asked).toEqual(["odile_holt"]);
  });

  test("the casting's form sends a group or a parking alone as the session panel does, and the whole casting only where the casting, its pin or its line changed", () => {
    const pressed = (character: CharacterReply, drafts: Record<string, string | boolean>): unknown => {
      const shown = view({ list: CAST, open: ODILE.id, character, drafts });
      press(shown.tree, "Set casting");
      return shown.pressed.at(-1);
    };
    const unpinned: CharacterReply = { ...RICH, character: { ...ODILE, casting: { as: "supporting", pinned: false, line: "Runs the ferry." } } };
    // Pinned, as it stands: the group goes with the casting and its pin as they stand.
    expect(pressed(RICH, { "casting.group": "The Ferry" })).toEqual({ what: "casting", body: { as: "principal", pin: true, group: "The Ferry" } });
    // Not pinned, as it stands: the group goes alone, naming no casting.
    expect(pressed(unpinned, { "casting.group": "The Ferry" })).toEqual({ what: "casting", body: { as: null, pin: false, group: "The Ferry" } });
    expect(pressed(unpinned, { "casting.parked": true })).toEqual({ what: "casting", body: { as: null, pin: false, parked: true } });
    // Changed: how large a part, its pin or its line is a casting of his own, and goes whole with the group.
    expect(pressed(unpinned, { "casting.group": "The Ferry", "casting.as": "extra" })).toEqual({ what: "casting", body: { as: "extra", pin: false, line: "Runs the ferry.", group: "The Ferry" } });
    expect(pressed(unpinned, { "casting.group": "The Ferry", "casting.pin": true })).toEqual({ what: "casting", body: { as: "supporting", pin: true, line: "Runs the ferry.", group: "The Ferry" } });
    expect(pressed(unpinned, { "casting.group": "The Ferry", "casting.line": "Keeps the toll." })).toEqual({ what: "casting", body: { as: "supporting", pin: false, line: "Keeps the toll.", group: "The Ferry" } });
    // Not cast yet, there is no casting to leave as it is.
    expect(pressed({ ...RICH, character: TOBIN }, { "casting.group": "The Ferry" })).toEqual({ what: "casting", body: { as: "supporting", pin: false, group: "The Ferry" } });
  });

  test("a casting's row says its group and its parked mark, and says it changed nothing only where it holds neither", () => {
    const row = (wrote: CharacterReply["castings"][number]["wrote"]) => ({ turn: "turn-2", message: 3, imported: false, by: "player", wrote });
    const castings = [
      row({ group: "The Ferry" }),
      row({ group: null }),
      row({ group: "  " }),
      row({ parked: true }),
      row({ parked: false }),
      row({ as: "supporting", pinned: false, group: " The Mill ", parked: true, line: "Keeps the toll.", why: "She asked." }),
      row({}),
    ];
    const { tree } = view({ list: CAST, open: ODILE.id, character: { ...RICH, castings } });
    const rows = elements(elements(tree).find((e) => e.props["data-section"] === "castings")?.props.children)
      .filter((e) => e.type === "span" && e.props.class === "rpe-line")
      .map((e) => textOf(e.props.children));
    expect(rows).toEqual([
      "in the group The Ferry",
      "taken out of its group",
      "taken out of its group",
      "parked",
      "no longer parked",
      "supporting, pin taken away, in the group The Mill, parked, “Keeps the toll.”, because She asked.",
      "no change to the casting itself",
    ]);
  });

  test("the list is by casting: principals, supporting characters under their group with their ensemble's state, extras with their line, those not cast; words narrow it", () => {
    const as = (id: string, name: string, casting: CastingRow | null) => ({ ...ODILE, id, name, casting });
    const list = {
      ...CAST,
      characters: [
        { ...ODILE, casting: { as: "principal" as const, pinned: false, line: null, parked: true } },
        as("char-wren", "Wren Miller", { as: "supporting", pinned: false, line: null, group: "The Mill" }),
        as("char-ash", "Ash Miller", { as: "supporting", pinned: false, line: null, group: "the mill" }),
        as("char-pell", "Pell", { as: "supporting", pinned: false, line: null }),
        as("char-guard", "A toll guard", { as: "extra", pinned: false, line: "Waves carts through." }),
        as("char-tobin", "Tobin Reede", null),
      ],
    };
    const { tree } = view({ list, ensembles: { "the-mill": "working" } });
    expect(section(tree, "principals")).toContain("Odile Holt");
    expect(section(tree, "principals")).toContain("parked");
    // "The Mill" and "the mill" differ only in case: one group, as the server keys its ensemble, named as its first member holds it.
    const mill = section(tree, "group:the-mill");
    expect(mill).toContain("Supporting: The Mill (2)");
    expect(mill).toContain("its ensemble: at work");
    expect(mill).toContain("Wren Miller");
    expect(mill).toContain("Ash Miller");
    expect(elements(tree).filter((e) => typeof e.props["data-section"] === "string" && (e.props["data-section"] as string).startsWith("group:")).length).toBe(1);
    expect(section(tree, "supporting")).toContain("Supporting, in no group (1)Pell");
    expect(section(tree, "extras")).toContain("Waves carts through.");
    expect(section(tree, "uncast")).toContain("Tobin Reede");
    const narrowed = view({ list, find: "mill" });
    expect(elements(narrowed.tree).filter((e) => typeof e.props["data-character"] === "string").map((e) => e.props["data-character"])).toEqual(["char-wren", "char-ash"]);
    expect(narrowed.text).toContain("its ensemble: being read");
  });

  test("a casting's share of the sheet shows, with every other section that holds anything; an empty one is offered to add, and shows once he adds it; the session is the page's panel", () => {
    const supporting = { ...ODILE, casting: { as: "supporting" as const, pinned: true, line: null, group: "The Ferry", parked: false } };
    const sessions: unknown[] = [];
    const session = (character: string, casting: string, pinned: boolean) => {
      sessions.push([character, casting, pinned]);
      return "the session panel";
    };
    const none = <T extends { items: unknown[]; total: number }>(list: T): T => ({ ...list, items: [], total: 0 });
    const bare: CharacterReply = { ...ODILE_RECORD, character: { ...supporting, person: null }, sources: [], history: none(ODILE_RECORD.history), knowledge: none(ODILE_RECORD.knowledge), perceptions: none(ODILE_RECORD.perceptions), files: none(ODILE_RECORD.files) };
    const ids = (tree: unknown) => elements(tree).filter((e) => e.type === "section" && typeof e.props["data-section"] === "string" && !["castings", "waits"].includes(e.props["data-section"] as string)).map((e) => e.props["data-section"]);
    const shown = view({ list: CAST, open: ODILE.id, character: bare }, undefined, session);
    expect(ids(shown.tree)).toEqual(["who", "looks", "speaks", "wants", "people", "remembers", "casting", "session"]);
    expect(shown.text).toContain("A supporting character has the short sheet");
    expect(section(shown.tree, "looks")).toContain("How they look: not written yet.");
    expect(section(shown.tree, "session")).toBe("Their sessionthe session panel");
    expect(sessions).toEqual([[ODILE.id, "supporting", true]]);
    for (const words of ["Their past", "What they know", "Material reality", "The lore bound to them", "The notes kept on them"]) press(shown.tree, words);
    expect(shown.pressed).toEqual([
      ["draft", "add.past", true],
      ["draft", "add.knows", true],
      ["draft", "add.owns", true],
      ["draft", "add.lore", true],
      ["draft", "add.notes", true],
    ]);
    expect(ids(view({ list: CAST, open: ODILE.id, character: bare, drafts: { "add.past": true } }, undefined, session).tree)).toContain("past");
    // What a section outside its share holds is shown all the same.
    expect(ids(view({ list: CAST, open: ODILE.id, character: { ...bare, sources: ODILE_RECORD.sources } }, undefined, session).tree)).toContain("lore");
    // An extra has its casting; the rest is offered.
    const extraOf = { ...bare.character, casting: { as: "extra" as const, pinned: false, line: "Waves carts through." }, waits: { ...bare.character.waits, perceptions: 0 } };
    const extra = view({ list: CAST, open: ODILE.id, character: { ...bare, character: extraOf, now: { parts: [], growth: [] }, base: [], mind: none(ODILE_RECORD.mind), memories: none(ODILE_RECORD.memories), relationships: none(ODILE_RECORD.relationships), growth: none(ODILE_RECORD.growth) } }, undefined, session);
    expect(ids(extra.tree)).toEqual(["casting"]);
    expect(extra.text).toContain("An extra has its line");
    press(extra.tree, "Their session");
    expect(extra.pressed).toEqual([["draft", "add.session", true]]);
  });

  test("the sheet sends just the selected words at their displayed revision, never from a historical or struck entry", async () => {
    const character = {
      ...RICH,
      mind: { ...RICH.mind, items: RICH.mind.items.map((item) => ({ ...item, rev: item.id })) },
      memories: { ...RICH.memories, items: RICH.memories.items.map((item) => ({ ...item, rev: item.id })) },
    };
    const shown = { list: CAST, open: ODILE.id, character, drafts: { "reword.mind-1": "Doubt.", "reword.mem-1": "A bell." } };
    const { tree, pressed } = view(shown);
    press(entry(tree, "mind-1"), "Save wording");
    press(entry(tree, "mem-1"), "Save wording");
    const body = { id: "mem-1", rev: "mem-1", text: "A bell." };
    expect(pressed).toEqual([{ what: "reword", body: { id: "mind-1", rev: "mind-1", text: "Doubt." } }, { what: "reword", body }]);
    expect(textOf(entry(tree, "mind-2"))).not.toContain("Save wording");
    expect(view({ ...shown, at: "turn-9" }).text).not.toContain("Save wording");
    const { client, asked } = askingClient();
    let state = NO_CAST;
    const reader = readCast(client, CHAT, (now) => { state = now; });
    asked[0]?.answer(CAST);
    await settle();
    reader.open(ODILE.id);
    asked.find((a) => a.key === "GET /api/v1/chats/:chat/cast/:character")?.answer(character);
    await settle();
    reader.draft("reword.mind-1", "Doubt.");
    reader.draft("reword.mem-1", body.text);
    reader.edit({ what: "reword", body });
    asked.at(-1)?.fail(new Error("Stale entry"));
    await settle();
    expect(state.editProblem).toContain("Stale entry");
    expect(state.drafts["reword.mem-1"]).toBe(body.text);
    reader.edit({ what: "reword", body });
    expect(asked.at(-1)).toMatchObject({ key: "POST /api/v1/chats/:chat/cast/:character/reword", params: { chat: CHAT, character: ODILE.id }, body });
    asked.at(-1)?.answer({ changed: true });
    await settle();
    expect(state.edited?.changed).toBe(true);
    expect(state.drafts["reword.mind-1"]).toBe("Doubt.");
    expect(state.drafts["reword.mem-1"]).toBeUndefined();
  });

  test("the casting form offers parking only for the resulting personal session and can clear a stale mark alone", () => {
    const form = (casting: CastingRow | null, drafts = {}, obsoleteParked = false) => view({ list: CAST, open: ODILE.id, character: { ...RICH, character: { ...ODILE, casting, obsoleteParked } }, drafts });
    const grouped: CastingRow = { as: "supporting", pinned: false, line: null, group: "Crew" };
    expect(form(null).text).not.toContain("Parked:");
    expect(form(grouped).text).not.toContain("Parked:");
    expect(form({ ...grouped, as: "extra" }).text).not.toContain("Parked:");
    expect(form(grouped, { "casting.group": "" }).text).toContain("Parked:");
    expect(form(grouped, { "casting.as": "principal" }).text).toContain("Parked:");
    const stale = form(null, {}, true);
    press(stale.tree, "Clear parking");
    expect(stale.pressed).toEqual([{ what: "casting", body: { as: null, pin: false, parked: false } }]);
  });

  test("a note posts to the notes route, a casting with its group to the casting route; the list's groups have their ensemble read from one member's session", async () => {
    const { client, asked } = askingClient();
    const reader = readCast(client, CHAT, () => undefined);
    const list = { ...CAST, characters: [{ ...ODILE, casting: { as: "supporting" as const, pinned: false, line: null, group: "The Mill" } }, { ...ODILE, id: "char-ash", casting: { as: "supporting" as const, pinned: false, line: null, group: "the mill" } }] };
    asked[0]?.answer(list);
    await settle();
    expect(asked.slice(1).map((a) => [a.key, a.params.character])).toEqual([["GET /api/v1/chats/:chat/cast/:character/session", ODILE.id]]);
    reader.open(ODILE.id);
    asked.find((a) => a.key === "GET /api/v1/chats/:chat/cast/:character")?.answer(ODILE_RECORD);
    await settle();
    const before = asked.length;
    reader.edit({ what: "note", body: { text: "Never crosses after dark." } });
    expect(asked[before]).toMatchObject({ key: "POST /api/v1/chats/:chat/cast/:character/notes", params: { chat: CHAT, character: ODILE.id }, body: { text: "Never crosses after dark." } });
    asked[before]?.answer({ changed: true, character: ODILE, notes: [] });
    await settle();
    reader.edit({ what: "casting", body: { as: "supporting", pin: false, group: null } });
    expect(asked.at(-1)).toMatchObject({ key: "POST /api/v1/chats/:chat/cast/:character/casting", body: { as: "supporting", pin: false, group: null } });
  });
});

test("a character's lens links their own voice and distinguishes withdrawn secrets", () => {
  const entry = ODILE_RECORD.knowledge.items[0]!;
  const knowledge = { ...ODILE_RECORD.knowledge, before: 0, after: 0, items: [
    { ...entry, fields: { secret: "bell", text: "The bell has cracked." }, struck: false },
    { ...entry, fields: { secret: "glass", text: "The glass was sold." }, struck: true },
  ] };
  const { tree, text, pressed } = view({ list: CAST, open: ODILE.id, character: { ...RICH, knowledge } });
  expect(text).toContain("Character Subjective Lens");
  expect(text).toContain("Known · 1");
  expect(text).toContain("Unknown · 1 withdrawn");
  expect(text).not.toMatch(/mem-\d+/);
  press(tree, "Open Inner Voice");
  expect(pressed).toEqual([["voice", "character:" + ODILE.id, "character"]]);
});
