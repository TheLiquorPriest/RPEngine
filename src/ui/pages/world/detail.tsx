// The detail of one thing of the world, opened from Browse or from a line of the Overview (plan §14): the level
// as the tree holds it at the chosen turn or at the head (`GET /world` at its ref, as the Tree reads it), every
// value with where it comes from and the change that wrote it (relations among them, each kept under its own key),
// the facts recorded beside them, what it holds, its typed systems, and each value's history, turn by turn;
// with the ways on: its level in the tree, its page for a person, a place or a quest, and the GM page to edit a
// person. A quest is no level of the tree: its record is the Quests page's, so the detail names it and goes there.
// It reads everything, secrets included.

import { useEffect, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import type { LevelNode, TurnId, WorldKindRow, WorldReply } from "../../../shared/api";
import { Badge, Banner, Button } from "../../../frontend/components";
import { useApp } from "../../app";
import { useRead } from "../../reading";
import { AwayFrom, FactLine, ReflectionLine, ValueRow, type WorldSlots } from "./parts";
import { type KindTab, KIND_OF_FOUND, readSearch, readWorld } from "./read";
import { History, Systems } from "./tools";

/** What is opened: a level by its ref, what the list that opened it knew of it, and the sort it is where that is known. */
export interface DetailTarget {
  ref: string;
  name: string | null;
  kind: KindTab | null;
  row: WorldKindRow | null;
}

/** Where the detail can send the page. */
export interface DetailActions {
  /** Opens a level in the tree, at a value of it where one is named (its history opens there). */
  onLevel(ref: string, key?: string): void;
  /** Opens a quest on the Quests page, by its id. */
  onQuest(id: string): void;
  /** Opens a place on the Places page, by its id. */
  onPlace(id: string): void;
  /** Opens the Cast page. */
  onCast(): void;
  /** Opens a person in the GM page's People, to edit, by their id. */
  onEdit(id: string): void;
}

/** A thing's id: what its ref names after the sort (`entity:wren`, `place:lamp-room`, `quest:errand`). */
export const idOf = (ref: string): string => ref.replace(/^(place|entity|quest):/, "");

/** A value's history, opened beside the value and closed again; read turn by turn from the chat's path. Its button names the value, so where several stand together (Between) each says whose it is. */
export function HistoryToggle(props: { chat: string; level: string; part: string; turn: TurnId | null }) {
  const [open, setOpen] = useState(false);
  return (
    <div class="lre-stack">
      <div class="lre-inline rpe-wrap">
        <Button size="sm" variant="ghost" icon="clock" current={open} onClick={() => setOpen((now) => !now)}>
          {`History of ${props.part}`}
        </Button>
      </div>
      {open ? <History chat={props.chat} at={props.level} part={props.part} turn={props.turn} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

/** The level's typed systems, read when asked for; it stands in a section of its own under the thing's head (`DetailView`). */
function SystemsToggle(props: { chat: string; level: string; turn: TurnId | null }) {
  const [open, setOpen] = useState(false);
  return (
    <div class="lre-stack">
      <div class="lre-inline rpe-wrap">
        <Button size="sm" variant="secondary" current={open} onClick={() => setOpen((now) => !now)}>
          {open ? "Hide its systems" : "Show its systems"}
        </Button>
      </div>
      {open ? <Systems chat={props.chat} level={props.level} turn={props.turn} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

export interface DetailViewProps {
  target: DetailTarget;
  /** The sort it is, where that is known (the list that opened it gave it, or the search found it). */
  kind: KindTab | null;
  /** Its level as the tree holds it, and the levels directly in it; null before they are read, and for a quest. */
  node: LevelNode | null;
  held: readonly LevelNode[];
  loading: boolean;
  problem: string | null;
  actions: DetailActions;
  onBack(): void;
  onOpen(target: DetailTarget): void;
  /** What stands under each value and fact (its history) and under the level (its systems): each has state of its own. */
  slots?: WorldSlots & { systems?: ComponentChildren };
}

const KIND_LABELS: Readonly<Record<KindTab, string>> = { people: "People", places: "Places", things: "Things", groups: "Groups", records: "Records", quests: "Quests" };

/** The ways from a thing to the pages that keep it, by what sort it is. */
function Ways(props: { target: DetailTarget; kind: KindTab | null; actions: DetailActions }) {
  const { target, kind, actions } = props;
  const id = idOf(target.ref);
  return (
    <div class="lre-inline rpe-wrap" data-ways>
      {kind === "quests" ? (
        <Button size="sm" onClick={() => actions.onQuest(id)}>
          On the Quests page
        </Button>
      ) : (
        <Button size="sm" onClick={() => actions.onLevel(target.ref)}>
          In Tree
        </Button>
      )}
      {kind === "places" ? (
        <Button size="sm" variant="ghost" onClick={() => actions.onPlace(id)}>
          On the Places page
        </Button>
      ) : null}
      {kind === "people" ? (
        <>
          <Button size="sm" variant="ghost" onClick={actions.onCast}>
            On the Cast page
          </Button>
          <Button size="sm" variant="ghost" onClick={() => actions.onEdit(id)}>
            Edit in GM → People
          </Button>
        </>
      ) : null}
    </div>
  );
}

/** One thing's detail as drawn from the level the tree holds for it. */
export function DetailView(props: DetailViewProps) {
  const { target, node, kind, actions } = props;
  const { row } = target;
  const title = node?.name ?? target.name ?? idOf(target.ref);
  const what = node?.what ?? row?.what ?? null;
  const apart = node === null ? [] : node.facts.filter((fact) => !node.values.some((line) => line.key === fact.key));
  const up = node?.parent ?? row?.where ?? null;
  const slots = props.slots ?? {};
  // One who travelled from here to another reality is not in it: they stand apart, away, with where they went.
  const held = props.held.filter((child) => child.away === undefined);
  const away = props.held.filter((child) => child.away !== undefined);
  return (
    <div class="lre-stack" data-view="browse" data-detail={target.ref}>
      <div class="lre-inline rpe-wrap">
        <Button size="sm" variant="ghost" onClick={props.onBack}>
          {kind === null ? "Back" : `All ${KIND_LABELS[kind].toLowerCase()}`}
        </Button>
        {up === null ? null : (
          <Button size="sm" variant="ghost" onClick={() => props.onOpen({ ref: up, name: row?.whereName ?? null, kind: null, row: null })}>
            {`In ${row?.whereName ?? up}`}
          </Button>
        )}
      </div>
      {props.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="It could not be read">
          <span>{props.problem}</span>
        </Banner>
      )}
      <section class="lre-section" data-section="detail">
        <div class="lre-section-head">
          <h3 class="lre-section-title">{title}</h3>
          <span class="lre-inline">
            {what === null ? null : <Badge>{what}</Badge>}
            {row?.tier == null ? null : <Badge>{row.tier}</Badge>}
            {node?.promise != null || row?.promised === true ? <Badge tone="warn">promised</Badge> : null}
            {node?.away !== undefined ? <Badge tone="warn">{`away in ${node.away}`}</Badge> : row?.gone === true ? <Badge tone="warn">gone</Badge> : null}
            {row?.open == null ? null : <Badge tone={row.open ? "accent" : "neutral"}>{row.open ? "open" : "closed"}</Badge>}
          </span>
        </div>
        <div class="lre-section-body lre-stack">
          <code class="lre-id rpe-meta">{target.ref}</code>
          {node?.promise == null ? null : (
            <Banner tone="warn" icon="alert" title="Promised, not yet built">
              <span data-node-promise>
                {`Settled: ${node.promise.settled.length > 0 ? node.promise.settled.join("; ") : "nothing yet"}. Owed: ${node.promise.owed.join(", ")}.`}
              </span>
            </Banner>
          )}
          {row?.stage == null ? null : <p class="rpe-line">{`Stands at ${row.stage}.`}</p>}
          {node === null ? null : <ReflectionLine node={node} />}
          <Ways target={target} kind={kind} actions={actions} />
        </div>
      </section>
      {slots.systems === undefined || node === null || kind === "quests" ? null : (
        <section class="lre-section" data-section="systems">
          <div class="lre-section-head">
            <h3 class="lre-section-title">Systems</h3>
          </div>
          <div class="lre-section-body lre-stack" data-slot="systems">
            <p class="rpe-meta">What the game's systems keep on it, each as its system keeps it, read when you show them.</p>
            {slots.systems}
          </div>
        </section>
      )}
      {kind === "quests" ? (
        <p class="rpe-meta" data-quest>A quest's record is kept on the Quests page: its objectives, stages and journal.</p>
      ) : node === null ? (
        props.loading ? <p class="lre-muted rpe-line">Reading it…</p> : null
      ) : (
        <>
          <section class="lre-section" data-section="values">
            <div class="lre-section-head">
              <h3 class="lre-section-title">Values and relations</h3>
            </div>
            <div class="lre-section-body lre-stack">
              {node.values.length === 0 && apart.length === 0 ? <p class="rpe-meta">Nothing is recorded on it.</p> : null}
              {node.values.map((line) => (
                <ValueRow key={line.key} node={node} line={line} facts={node.facts.filter((fact) => fact.key === line.key)} slots={slots} />
              ))}
              {apart.length === 0 ? null : (
                <div class="lre-stack">
                  <span class="rpe-caption">Facts on it</span>
                  {apart.map((fact) => (
                    <FactLine key={fact.id} fact={fact} below={slots.fact?.(node, fact)} />
                  ))}
                </div>
              )}
            </div>
          </section>
          {held.length === 0 ? null : (
            <section class="lre-section" data-section="holds">
              <div class="lre-section-head">
                <h3 class="lre-section-title">What is in it</h3>
              </div>
              <ul class="lre-section-body rpe-plain lre-stack">
                {held.map((child) => (
                  <li key={child.ref} class="rpe-entry" data-ref={child.ref}>
                    <div class="lre-spread">
                      <span class="lre-inline rpe-wrap">
                        <span class="rpe-strong">{child.name ?? idOf(child.ref)}</span>
                        {child.what === null ? null : <Badge>{child.what}</Badge>}
                      </span>
                      <Button size="sm" onClick={() => props.onOpen({ ref: child.ref, name: child.name, kind: null, row: null })}>
                        Details
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {away.length === 0 ? null : (
            <section class="lre-section" data-section="away">
              <div class="lre-section-body">
                <AwayFrom levels={away} onOpen={(ref) => props.onOpen({ ref, name: away.find((l) => l.ref === ref)?.name ?? null, kind: null, row: null })} />
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

/**
 * The detail of one thing, read from the tree at the chosen turn (the chat's head when none), again when either changes; in `reality`
 * where the page looks into another than the scene's, with no history or systems, which are read in the scene's.
 */
export function DetailPane(props: DetailActions & { chat: string; turn: TurnId | null; reality?: string | null; target: DetailTarget; onBack(): void; onOpen(target: DetailTarget): void }) {
  const app = useApp();
  const { chat, turn, target } = props;
  const reality = props.reality ?? null;
  const quest = target.kind === "quests" || target.ref.startsWith("quest:");
  const [shown, setShown] = useState<{ answer: WorldReply | null; loading: boolean; problem: string | null }>({ answer: null, loading: !quest, problem: null });
  useEffect(() => {
    if (quest) {
      setShown({ answer: null, loading: false, problem: null });
      return;
    }
    setShown({ answer: null, loading: true, problem: null });
    return readWorld(app.client, chat, { at: target.ref, depth: 1, values: "all", turn }, (result) => setShown({ answer: result.answer, loading: false, problem: result.problem }), reality);
  }, [chat, turn, target.ref, quest, reality]);
  const byRef = new Map((shown.answer?.nodes ?? []).map((n) => [n.ref, n]));
  const node = shown.answer === null ? null : (byRef.get(shown.answer.at) ?? null);
  const held = (node?.children ?? []).flatMap((ref) => byRef.get(ref) ?? []);
  // What sort an entity is, where the list that opened it did not say: the world's search names the sort of what it finds.
  const nameToFind = node?.name ?? null;
  const unknown = target.kind === null && !quest && target.ref.startsWith("entity:") && nameToFind !== null && reality === null;
  const found = useRead(unknown ? () => readSearch(app.client, chat, nameToFind as string, undefined, undefined, turn) : null, [chat, turn, target.ref, nameToFind]);
  const hit = found.value?.hits.find((h) => h.ref === target.ref);
  const kind: KindTab | null = target.kind ?? (target.ref.startsWith("place:") ? "places" : quest ? "quests" : hit === undefined ? null : KIND_OF_FOUND[hit.kind]);
  const slots: WorldSlots & { systems?: ComponentChildren } =
    reality !== null
      ? {}
      : {
          value: (n, line) => <HistoryToggle key={line.key} chat={chat} level={n.ref} part={line.key} turn={turn} />,
          fact: (n, fact) => <HistoryToggle key={fact.id} chat={chat} level={n.ref} part={fact.key} turn={turn} />,
          systems: node === null ? undefined : <SystemsToggle chat={chat} level={node.ref} turn={turn} />,
        };
  return <DetailView target={target} kind={kind} node={node} held={held} loading={shown.loading} problem={shown.problem} actions={props} onBack={props.onBack} onOpen={props.onOpen} slots={slots} />;
}
