// World (plan §14): the chat's world, seen in views under one bar: Overview (what stands now, as the Author is
// given it), Tree, and the ones the bar adds. The turn the world is seen at is chosen once and held by all of
// them. Tree is the chat's world as one tree (plan §6.4), opened at any level and to any depth, at
// the chat's head or as it stood at one of its turns. Each level shows what is beneath it, and its values,
// each with where it comes from (its own, inherited from a level above, or kept by a game system) and the
// change that last wrote it; beside each value stand the facts recorded on the level with the same key,
// which never overwrite it (plan §6.6). Any value or fact can be changed or removed as the
// owner's own edit, any value's history is read turn by turn, a level's typed systems are read as each
// keeps them, what a turn's time brought due is shown where it concerns, and an earlier reply showing
// another swipe lists the later changes that no longer apply. Its address is a level and a value
// (`at: [level, key]`), so a link from a panel lands there, in the tree.

import { Skeleton } from "../../../frontend/skeleton";
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { DueReply, LevelNode, TurnRow, WorldReply } from "../../../shared/api";
import { useApp } from "../../app";
import { Badge, Banner, Button, PageHeader } from "../../../frontend/components";
import type { PageEntry } from "../../page-entry";
import { useRead } from "../../reading";
import { KeptThings } from "../../kept/things-page";
import { useUiSetting } from "../../ui-settings";
import type { NotAppliedReply } from "../../../shared/api";
import { counted } from "../../words";
import { readTurns } from "../turns";
import { START_VIEW, TurnPicker, ViewBar, type WorldViewId } from "./bar";
import { BetweenPane } from "./between";
import { BrowsePane } from "./browse";
import type { DetailActions, DetailTarget } from "./detail";
import { GivenPane } from "./given";
import { OverviewPane } from "./overview";
import { OwnValuesSection } from "./own";
import { NodeTree, type WorldSlots } from "./parts";
import { readDue, readNotApplied, readRealities, readWorld, type ValuesShown, WORLD_START, type WorldQuery } from "./read";
import { DueItem, EditReality, NodeTools, RowTools } from "./tools";
import { LookingNote, RealityPicker, realityLook, useOffered } from "../../../frontend/realities";
import type { RealitiesHeld } from "../../../shared/state-view";

export { readWorld, WORLD_START };
export type { ValuesShown, WorldQuery, WorldResult } from "./read";

const VALUE_CHOICES: readonly { values: ValuesShown; words: string }[] = [
  { values: "all", words: "With what it inherits" },
  { values: "own", words: "Its own" },
  { values: "none", words: "None" },
];

/** The later changes that no longer apply on the swipe an earlier reply now shows, each with its turn and why. */
export function NotApplied(props: { read: NotAppliedReply | null }) {
  const { read } = props;
  if (read === null || read.reply === null || read.items.length === 0) return null;
  return (
    <Banner tone="warn" icon="alert" title={`Reply ${read.reply.n} shows another swipe: ${counted(read.items.length, "later change")} no longer apply`}>
      <span>The later turns' changes are applied again on top of the swipe now showing; these could not be. Flipping back restores what was.</span>
      <ul class="rpe-reports" data-not-applied>
        {read.items.map((item) => (
          <li key={item.change}>
            Turn {item.n}: {item.words || item.op} — {item.reason}
          </li>
        ))}
      </ul>
    </Banner>
  );
}

/** How many of the things the turn's time brought due have nothing recorded for them yet, counted from the same items the list shows. */
function DueLeft(props: { items: readonly { changes: readonly string[] }[] }) {
  const left = props.items.filter((item) => item.changes.length === 0).length;
  return <p class="rpe-meta lre-section-body">{`${left} of these ${props.items.length} ${left === 1 ? "has" : "have"} no outcome recorded yet.`}</p>;
}

/** What the chosen turn's time brought due, each with the outcome recorded for it; those at a level also show at it. */
export function DueSection(props: { read: DueReply | null }) {
  const { read } = props;
  if (read === null || read.items.length === 0) return null;
  return (
    <section class="lre-section" data-section="due">
      <div class="lre-section-head">
        <h3 class="lre-section-title">What the time brought due</h3>
        {read.span === null ? null : <Badge>{`${read.span.from} to ${read.span.to}`}</Badge>}
      </div>
      <ul class="lre-section-body rpe-plain lre-stack">
        {read.items.map((item, i) => (
          <DueItem key={i} item={item} />
        ))}
      </ul>
      {read.more === 0 && read.items.some((item) => item.changes.length === 0) ? <DueLeft items={read.items} /> : null}
      {read.more === 0 ? null : <p class="rpe-meta lre-section-body">{read.more === null ? "More fell due than this list holds." : `${counted(read.more, "more item")} fell due than this list holds.`}</p>}
    </section>
  );
}

export interface WorldViewProps {
  query: WorldQuery;
  answer: WorldReply | null;
  loading: boolean;
  /** RPE's refusal of the last read, in its words; null when it answered. */
  problem: string | null;
  /** The chat's turns on RPE, newest first, to see the world as it stood at one; null until read. */
  turns: readonly TurnRow[] | null;
  /** Older turns remain to be read for "As it stood", and the way to read them. */
  moreTurns?: { more: boolean; onMore(): void };
  onQuery(next: WorldQuery): void;
  /** What stands beside the tree's values and levels, and above it. */
  slots?: WorldSlots;
  /** What this chat plays by on its own, which stands above the tree. */
  own?: ComponentChildren;
  notApplied?: NotAppliedReply | null;
  due?: DueReply | null;
  /** The bar of views, under the header. */
  bar?: ComponentChildren;
}

export function WorldView(props: WorldViewProps) {
  const { query, answer } = props;
  const byRef = new Map((answer?.nodes ?? []).map((node) => [node.ref, node]));
  const root = answer === null ? undefined : byRef.get(answer.at);
  const parent = root?.parent ?? null;
  return (
    <div class="lre-stack rpe-page" data-page="world">
      <PageHeader title="World" subtitle="Author Lens · Explore the world from regions down to individual records." />
      {props.bar}
      {props.own}
      <NotApplied read={props.notApplied ?? null} />
      <div class="lre-stack rpe-controls">
        <form
          class="rpe-point"
          onSubmit={(event) => {
            event.preventDefault();
            const at = new FormData(event.currentTarget).get("at");
            if (typeof at === "string" && at.trim() !== "") props.onQuery({ ...query, at: at.trim() });
          }}
        >
          <label class="lre-field">
            <span class="label">Level</span>
            <input key={query.at} name="at" class="lre-input" defaultValue={query.at} spellcheck={false} autoComplete="off" />
          </label>
          <button type="submit" class="lre-btn">
            Open
          </button>
        </form>
        <div class="lre-inline rpe-wrap">
          {parent === null ? null : (
            <Button size="sm" onClick={() => props.onQuery({ ...query, at: parent })}>
              Up a level
            </Button>
          )}
          {query.at === "world" ? null : (
            <Button size="sm" variant="ghost" onClick={() => props.onQuery({ ...query, at: "world" })}>
              The whole world
            </Button>
          )}
          <span class="lre-inline" aria-label="Depth">
            <Button size="sm" variant="ghost" disabled={query.depth === 0} onClick={() => props.onQuery({ ...query, depth: query.depth - 1 })}>
              Fewer levels
            </Button>
            <span class="lre-num rpe-meta">{counted(query.depth, "level")} down</span>
            <Button size="sm" variant="ghost" onClick={() => props.onQuery({ ...query, depth: query.depth + 1 })}>
              More levels
            </Button>
          </span>
        </div>
        <div class="lre-seg" role="group" aria-label="Values">
          {VALUE_CHOICES.map((choice) => (
            <button key={choice.values} type="button" aria-pressed={query.values === choice.values ? "true" : "false"} onClick={() => props.onQuery({ ...query, values: choice.values })}>
              {choice.words}
            </button>
          ))}
        </div>
        <TurnPicker turn={query.turn} turns={props.turns} more={props.moreTurns} onTurn={(turn) => props.onQuery({ ...query, turn })} />
      </div>
      {props.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="The world could not be read">
          <span>{props.problem}</span>
        </Banner>
      )}
      <DueSection read={props.due ?? null} />
      {root === undefined ? props.loading ? <Skeleton label="Loading the world" /> : null : <NodeTree node={root} byRef={byRef} root query={query} slots={props.slots ?? {}} onQuery={props.onQuery} />}
      {props.slots?.things === undefined ? null : <div data-slot="things">{props.slots.things}</div>}
    </div>
  );
}

/** The page's header and its bar of views, round one of the views that is not the tree (which draws its own). */
export function WorldFrame(props: { subtitle: string; bar: ComponentChildren; children?: ComponentChildren }) {
  return (
    <div class="lre-stack rpe-page" data-page="world">
      <PageHeader title="World" subtitle={`Author Lens · ${props.subtitle}`} />
      {props.bar}
      {props.children}
    </div>
  );
}

const VIEW_SUBTITLES: Readonly<Record<Exclude<WorldViewId, "tree">, string>> = {
  overview: "The scene, its surroundings and what is coming due.",
  browse: "Its people, places, things, groups, records and quests: look one up, or open it.",
  given: "The world state as the Author was given it at the start of a turn, as text.",
  between: "What changed in the world between two turns.",
};

/** The World page of a chat: the bar of views, the turn they share, and the view chosen, read again whenever where it looks changes. */
export function WorldPage(props: { chat: string; at?: readonly string[] }) {
  const app = useApp();
  const { chat } = props;
  const level = props.at?.[0] ?? WORLD_START.at;
  const focus = props.at?.[1] ?? null;
  const turnsAtATime = useUiSetting("turnsAtATime");
  const [view, setView] = useState<WorldViewId>(props.at === undefined ? START_VIEW : "tree");
  // The thing Browse has open (from its list, or from a line of the Overview).
  const [detail, setDetail] = useState<DetailTarget | null>(null);
  const [rest, setRest] = useState<Omit<WorldQuery, "at">>({ depth: WORLD_START.depth, values: WORLD_START.values, turn: WORLD_START.turn });
  const query: WorldQuery = { at: level, ...rest };
  const [shown, setShown] = useState<{ answer: WorldReply | null; loading: boolean; problem: string | null }>({ answer: null, loading: true, problem: null });
  const [turns, setTurns] = useState<readonly TurnRow[] | null>(null);
  const [more, setMore] = useState(false);
  const [changes, setChanges] = useState(0);
  // The reality he picked to look into (null: none, so the scene's); held by every view, as the turn is. Where the chat holds more than
  // one, its turns' list says how many and the scene's (`held`), which every view reads; none, and no list is asked for.
  const [picked, setPicked] = useState<string | null>(null);
  const [held, setHeld] = useState<RealitiesHeld | null>(null);
  const reader = useRef<{ more(): void } | null>(null);
  // An address that names a level (a link from a panel) opens the tree there.
  const address = props.at?.join("\u0000") ?? "";
  useEffect(() => {
    if (address !== "") setView("tree");
  }, [address]);
  useEffect(() => {
    setView(props.at === undefined ? START_VIEW : "tree");
    setRest({ depth: WORLD_START.depth, values: WORLD_START.values, turn: WORLD_START.turn });
    setDetail(null);
    setPicked(null);
    setHeld(null);
    setShown({ answer: null, loading: true, problem: null });
    setTurns(null);
    setMore(false);
  }, [chat]);
  useEffect(() => {
    // A read that failed leaves them unknown: the page then says nothing of whether any turn was played.
    const reading = readTurns(app.client, chat, turnsAtATime, (read) => {
      if (read.loading || read.problem !== null) return;
      setTurns(read.turns);
      setMore(read.more);
      setHeld(read.realities ?? null);
    });
    reader.current = reading;
    return reading.stop;
  }, [chat, turnsAtATime]);
  // The realities the chat holds at the turn shown, read only where it holds more than one: a picker only then.
  const offered = useOffered(held, () => readRealities(app.client, chat, rest.turn), `${chat}\u0000${rest.turn ?? ""}`);
  const look = realityLook(offered, picked);
  // What the reads look into: another than the scene's, or none, so a chat of one reality, or one looking at the scene's, reads as it always did.
  const reality = look.looking ? look.shown : null;
  const tree = view === "tree";
  useEffect(() => {
    if (!tree) {
      setShown({ answer: null, loading: false, problem: null });
      return;
    }
    setShown((held) => ({ ...held, loading: true }));
    return readWorld(app.client, chat, query, (result) => setShown((held) => ({ answer: result.answer ?? held.answer, loading: false, problem: result.problem })), reality);
  }, [chat, tree, level, rest.depth, rest.values, rest.turn, changes, reality]);
  const head = rest.turn === null;
  // What no longer applies and what fell due are the scene's, and so is every edit: none of them is shown while another reality is looked into.
  const notApplied = useRead(tree && head && reality === null ? () => readNotApplied(app.client, chat) : null, [chat, tree, head, changes, reality]);
  const due = useRead(tree && reality === null ? () => readDue(app.client, chat, rest.turn) : null, [chat, tree, rest.turn, changes, reality]);
  const dueAt = (ref: string) => (due.value?.items ?? []).filter((item) => item.at === ref);
  const onChanged = (): void => setChanges((n) => n + 1);
  const slots: WorldSlots =
    reality !== null
      ? {}
      : {
          things: <KeptThings chat={chat} />,
          node: (node: LevelNode) => <NodeTools key={node.ref} chat={chat} node={node} turn={rest.turn} due={dueAt(node.ref)} onChanged={onChanged} />,
          value: (node, line) => <RowTools key={line.key} chat={chat} level={node.ref} part={line.key} as="value" current={line.value} turn={rest.turn} startOpen={node.ref === level && line.key === focus} onChanged={onChanged} />,
          fact: (node, fact) => <RowTools key={fact.id} chat={chat} level={node.ref} part={fact.key} as="fact" current={fact.value} turn={rest.turn} startOpen={false} onChanged={onChanged} />,
        };
  const bar = (
    <ViewBar
      view={view}
      onView={(next) => {
        setDetail(null);
        setView(next);
      }}
    />
  );
  // The picker and what the page says while it looks: under the bar, where every view has them.
  const bars = (
    <>
      {bar}
      <RealityPicker offered={offered} look={look} onPick={(id) => setPicked(id)} />
      <LookingNote look={look} onScene={() => setPicked(null)} />
    </>
  );
  if (tree) {
    return (
      <EditReality.Provider value={look.shown}>
        <WorldView
          query={query}
          {...shown}
          turns={turns}
          moreTurns={{ more, onMore: () => reader.current?.more() }}
          slots={slots}
          own={reality === null ? <OwnValuesSection chat={chat} /> : undefined}
          notApplied={notApplied.value}
          due={due.value}
          bar={bars}
          onQuery={(next) => {
            setRest({ depth: next.depth, values: next.values, turn: next.turn });
            if (next.at !== level) app.go({ page: "world", chat, at: [next.at] });
          }}
        />
      </EditReality.Provider>
    );
  }
  /** Opens a level in the tree, at a value of it where one is named (its history opens there). */
  const openLevel = (ref: string, key?: string): void => {
    setView("tree");
    app.go({ page: "world", chat, at: key === undefined ? [ref] : [ref, key] });
  };
  const actions: DetailActions = {
    onLevel: openLevel,
    onQuest: (id) => app.go({ page: "quests", chat, at: [id] }),
    onPlace: (id) => app.go({ page: "places", chat, at: [id] }),
    onCast: () => app.go({ page: "cast", chat }),
    onEdit: (id) => app.go({ page: "gm", chat, at: ["people", id] }),
  };
  const picker = <TurnPicker turn={rest.turn} turns={turns} more={{ more, onMore: () => reader.current?.more() }} onTurn={(turn) => setRest((held) => ({ ...held, turn }))} />;
  return (
    <WorldFrame subtitle={VIEW_SUBTITLES[view as Exclude<WorldViewId, "tree">]} bar={bars}>
      {view === "between" ? null : picker}
      {look.named !== null && look.looking && (view === "overview" || view === "given") ? (
        <p class="rpe-meta" data-reality-briefing>{`This view is what the Author is given, and the Author is given the scene's reality: it shows ${look.named.scene.name}, whichever reality you look at.`}</p>
      ) : null}
      {view === "between" ? (
        <BetweenPane chat={chat} turns={turns} onLevel={openLevel} />
      ) : view === "given" ? (
        <GivenPane chat={chat} turn={rest.turn} turns={turns} />
      ) : view === "overview" ? (
        <OverviewPane
          chat={chat}
          turn={rest.turn}
          onLevel={openLevel}
          onQuest={actions.onQuest}
          onDetails={(ref) => {
            setDetail({ ref, name: null, kind: null, row: null });
            setView("browse");
          }}
        />
      ) : (
        <BrowsePane chat={chat} turn={rest.turn} reality={reality} detail={detail} onDetail={setDetail} {...actions} />
      )}
    </WorldFrame>
  );
}

export const entry: PageEntry = { id: "world", title: "World", icon: "globe", shells: ["web", "drawer"], needsChat: true, often: true, order: 40, render: (route) => <WorldPage chat={route.chat} at={route.at} /> };
