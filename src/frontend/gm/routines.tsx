// GM → Routines (plan §14, the GM view; DESIGN §8): everyone's routine as the GM sees it in this chat, and the controls that change it, each
// one edit with its Undo through the GM's editor. The list shows who the chat changed (you, the story or a message of the player's); one
// person opened (the page's address names them) shows how their routine binds them and why, their day with why each block is there, their
// routine's blocks (switch one off for them here, or drop this chat's change), their schedules (their own version for this chat, switched
// off, or dropped), what the story established about them, and the invitations they made and had. The builders of every edit are
// castlife's (`routines-ops.ts`); the page is under `frontend/gm` because the kept view of the GM page may not import a pack.

import { useEffect, useId, useRef, useState } from "preact/hooks";
import type { EditOp } from "../../shared/edit-ops";
import type { EntityId } from "../../shared/ids";
import type { EffectiveBlock, EffectiveSchedule, InvitationView, LaidBlock, RoutineAwareness, RoutineChangeSummary, RoutineGmView, RoutineMode, RoutineRead, RoutineReadResult, RoutineRole, SkipLife, StoryHoldView } from "../../shared/routines";
import { AWARENESS_LABEL, isOff, ROUTINE_AWARENESS, ROUTINE_MODE_LABEL, ROUTINE_MODES, ROUTINE_ROLE_LABEL, ROUTINE_ROLES, SKIP_LIFE_LABEL, storySourceLabel } from "../../shared/routines";
import type { ScheduleDef } from "../../shared/world";
import { AWARENESS_NOTE, BINDING_LABEL, bindingNote, bindingOf, blockOffOp, blockWhen, CHANGED_LABEL, changedBy, daysWords, dropBlockOp, dropScheduleOp, followOp, HOLD_BY, invitationGround, MODE_NOTE, originWords, ownerWords, placeWords, ROLE_NOTE, scheduleDraft, scheduleOffOp, scheduleOwnOp, scheduleRows, shadowWords, SKIP_NOTE, sourceWords, storyChanges, targetWords, TIER_LABEL, untilWords } from "../../packs/castlife/ui/routines-ops";
import { useApp, useChatWorld, useView } from "../app";
import { EVERY, ScheduleForm } from "../build/schedule-form";
import { Badge, Banner, Button, Empty, Field, List, ListRow, SaveBar, SearchField, Section, Seg } from "../components";
import { type BulkEditor, nameOf } from "./editor";
import { ActionRow, ActionRows, GmPage, SheetLink } from "./ui";

/** What the section is given: the chat, the GM's editor over the parts it reads (the roster, the places, `routineRoles`), and the address. */
export interface RoutinesProps {
  chat: string;
  editor: BulkEditor;
  /** The person the page's address names; null for the list. */
  id: string | null;
  open(id: string | null): void;
}

/** A read of `lre.routine`, made again when `again` moves: undefined until the first lands, null when it failed (RPE said why in a toast). */
function useRoutine(chat: string, ask: RoutineRead, again: readonly unknown[]): RoutineReadResult | null | undefined {
  const app = useApp();
  const [read, setRead] = useState<RoutineReadResult | null | undefined>(undefined);
  const key = JSON.stringify(ask);
  useEffect(() => {
    let live = true;
    void app.request({ type: "lre.routine", chatId: chat, ...ask }).then((result) => {
      if (live) setRead(result);
    });
    return () => {
      live = false;
    };
  }, [chat, key, ...again]);
  return read;
}

/** Lines one under another; a line that is null is left out. */
function Lines(props: { lines: readonly (string | null | undefined)[] }) {
  const lines = props.lines.filter((line): line is string => line !== null && line !== undefined && line !== "");
  return (
    <span class="lre-gm-routines-lines">
      {lines.map((line, i) => (
        <span key={i}>{line}</span>
      ))}
    </span>
  );
}

// ---------------------------------------------------------------- how they follow it

/** A choice among values, with "the world's way" (null) first and what the chosen one means under it. */
function Pick<T extends string>(props: { label: string; value: T | null; options: readonly { value: T; label: string }[]; world: string; note: string; disabled: boolean; onChange(value: T | null): void }) {
  const id = useId();
  return (
    <Field label={props.label} help={props.note} for={id}>
      <select
        id={id}
        class="lre-input"
        value={props.value ?? ""}
        disabled={props.disabled}
        onChange={(event) => props.onChange(props.options.find((o) => o.value === event.currentTarget.value)?.value ?? null)}
      >
        <option value="">{props.world}</option>
        {props.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

/** How this chat has them follow their routine: the mode, how the story bends it, their role and how they spend a time skip. Save is one edit. */
function FollowForm(props: { view: RoutineGmView; busy: boolean; send(op: EditOp, done: string): void }) {
  const { view } = props;
  const own = view.follow.chat;
  const [mode, setMode] = useState<RoutineMode>(own?.mode ?? "follows");
  const [awareness, setAwareness] = useState<RoutineAwareness | null>(own?.awareness ?? null);
  const [role, setRole] = useState<RoutineRole | null>(own?.role ?? null);
  const [skips, setSkips] = useState<SkipLife | null>(own?.skips ?? null);
  // What the chat holds moved (an edit, a turn): the form starts from it again. A form just opened starts from it already.
  const stored = JSON.stringify(own);
  const seen = useRef(stored);
  useEffect(() => {
    if (seen.current === stored) return;
    seen.current = stored;
    setMode(own?.mode ?? "follows");
    setAwareness(own?.awareness ?? null);
    setRole(own?.role ?? null);
    setSkips(own?.skips ?? null);
  }, [stored]);
  const tier = view.tier ?? "background";
  const worldRole = view.settings.roles[tier];
  const worldSkips = view.settings.skips[tier];
  const skipOptions = (["stay", "routine", ...(own?.skips === "model" ? (["model"] as const) : [])] as const).map((value) => ({ value, label: SKIP_LIFE_LABEL[value] }));
  const changed = mode !== (own?.mode ?? "follows") || awareness !== (own?.awareness ?? null) || role !== (own?.role ?? null) || skips !== (own?.skips ?? null);
  return (
    <Section title="How they follow it in this chat">
      <div class="lre-stack" data-lre-follow>
        <Field label="Their routine" help={MODE_NOTE[mode]}>
          <Seg<RoutineMode> label="Their routine" value={mode} options={ROUTINE_MODES.map((value) => ({ value, label: ROUTINE_MODE_LABEL[value] }))} onChange={setMode} disabled={props.busy} />
        </Field>
        <Pick<RoutineRole>
          label="Their role"
          value={role}
          options={ROUTINE_ROLES.map((value) => ({ value, label: ROUTINE_ROLE_LABEL[value] }))}
          world={`As their level's (${TIER_LABEL[tier]}): ${ROUTINE_ROLE_LABEL[worldRole]}`}
          note={ROLE_NOTE[role ?? worldRole]}
          disabled={props.busy}
          onChange={setRole}
        />
        <Pick<RoutineAwareness>
          label="How the story bends it"
          value={awareness}
          options={ROUTINE_AWARENESS.map((value) => ({ value, label: AWARENESS_LABEL[value] }))}
          world={`As the world sets it: ${AWARENESS_LABEL[view.settings.awareness]}`}
          note={AWARENESS_NOTE[awareness ?? view.settings.awareness]}
          disabled={props.busy}
          onChange={setAwareness}
        />
        <Pick<SkipLife>
          label="A time skip"
          value={skips}
          options={skipOptions}
          world={`As their level's (${TIER_LABEL[tier]}): ${SKIP_LIFE_LABEL[worldSkips]}`}
          note={SKIP_NOTE[skips ?? worldSkips]}
          disabled={props.busy}
          onChange={setSkips}
        />
        <div class="lre-inline">
          <Button variant="primary" disabled={props.busy || !changed} onClick={() => props.send(followOp(view.entity, mode, awareness, role, skips), `Changed how ${view.name} follows their routine in this chat.`)}>
            Save
          </Button>
          {own === null ? null : (
            <Button disabled={props.busy} onClick={() => props.send(followOp(view.entity, "follows", null, null, null), `${view.name} follows their routine as the world sets it again.`)}>
              Back to the world's way
            </Button>
          )}
        </div>
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------- their day

function DaySection(props: { view: RoutineGmView; name(id: string): string; busy: boolean; onDay(index: number): void }) {
  const { view } = props;
  const { day } = view;
  return (
    <Section
      title={`Their day: ${day.label}`}
      aside={
        <span class="lre-inline">
          <Button size="sm" variant="ghost" icon="chevron-left" disabled={props.busy} onClick={() => props.onDay(day.index - 1)}>
            Day before
          </Button>
          <Button size="sm" variant="ghost" iconAfter="chevron-right" disabled={props.busy} onClick={() => props.onDay(day.index + 1)}>
            Day after
          </Button>
        </span>
      }
    >
      {day.blocks.length === 0 ? (
        <p class="lre-gm-none">Nothing is laid for this day.</p>
      ) : (
        <ActionRows label={`Their day: ${day.label}`}>
          {day.blocks.map((block: LaidBlock, i) => (
            <ActionRow
              key={`${block.start}:${i}`}
              title={
                <span class="lre-gm-routines-slot">
                  <span class="lre-gm-routines-time">{`${block.from}–${block.to}`}</span>
                  <span>{block.label}</span>
                </span>
              }
              subtitle={<Lines lines={[block.placeName === null ? null : `At ${block.placeName}`, originWords(block.origin, props.name), ...block.reasons]} />}
            />
          ))}
        </ActionRows>
      )}
      {view.skip === null || view.skip.note === null ? null : <p class="lre-gm-routines-intro">{`The last time skip: ${view.skip.note}`}</p>}
    </Section>
  );
}

// ---------------------------------------------------------------- their routine's blocks

function BlockRow(props: { block: EffectiveBlock; view: RoutineGmView; now: number; name(id: string): string; busy: boolean; send(op: EditOp, done: string): void }) {
  const { block, view } = props;
  const entry = block.block;
  const off = isOff(entry);
  const label = off ? entry.id : entry.label;
  const own = block.owner.level === "chat";
  return (
    <ActionRow
      title={label}
      subtitle={
        <Lines
          lines={[
            off ? "Switched off for them" : blockWhen(entry),
            off ? null : placeWords(entry.place, props.name),
            off ? null : daysWords(entry),
            `${ownerWords(block.owner)} · ${sourceWords(block.source, props.now)}`,
            shadowWords(block),
          ]}
        />
      }
      id={entry.id}
      value={off ? <Badge tone="warn">Off</Badge> : undefined}
      actions={
        <>
          {off ? null : (
            <Button size="sm" variant="secondary" disabled={props.busy} onClick={() => props.send(blockOffOp(view.entity, entry.id), `${label} is off for ${view.name} in this chat.`)}>
              Switch off
            </Button>
          )}
          {own ? (
            <Button size="sm" variant="ghost" disabled={props.busy} onClick={() => props.send(dropBlockOp(view.entity, entry.id), `Dropped this chat's change to ${label} for ${view.name}.`)}>
              Drop the change
            </Button>
          ) : null}
        </>
      }
    />
  );
}

// ---------------------------------------------------------------- their schedules

/** The editor of their own version of a schedule in this chat: its slots and when it repeats; Save is one edit, refused first with the problems when the slots do not read. */
function OwnSchedule(props: { view: RoutineGmView; schedule: EffectiveSchedule; busy: boolean; onClose(): void; send(op: EditOp, done: string): void }) {
  const { view, schedule } = props;
  const app = useApp();
  const doc = useChatWorld(app.send);
  const [draft, setDraft] = useState<ScheduleDef>(() => scheduleDraft(schedule, view.entity));
  const [problems, setProblems] = useState<string[]>([]);
  const target = targetWords(schedule.target);
  const save = () => {
    const made = scheduleOwnOp(view.entity, schedule.schedule, draft.slots, draft.recurrence, schedule.recurrence);
    if ("problems" in made) {
      setProblems(made.problems);
      return;
    }
    setProblems([]);
    props.send(made.op, `Gave ${view.name} their own version of the schedule for ${target} in this chat.`);
    props.onClose();
  };
  return (
    <GmPage name="routines-schedule" title={`Their own version: ${target}`} subtitle={`${view.name}, in this chat only`} backLabel="Back to their routine" onBack={props.onClose}>
      {doc === null ? (
        <Empty icon="hourglass">Reading the world…</Empty>
      ) : (
        <ScheduleForm value={draft} doc={doc} path={`routines.${view.entity}.schedules.${schedule.schedule}`} fixed={<span class="lre-field-help">{`This sets ${target} for ${view.name} in this chat, over the world's schedule. Nothing in the world changes.`}</span>} onChange={setDraft} />
      )}
      {problems.length === 0 ? null : (
        <Banner tone="warn" icon="alert" title="This version cannot be saved yet">
          <span class="lre-gm-routines-lines">
            {problems.map((problem) => (
              <span key={problem}>{problem}</span>
            ))}
          </span>
        </Banner>
      )}
      <SaveBar>
        <Button variant="primary" disabled={props.busy || doc === null} onClick={save}>
          Save their version
        </Button>
        <Button onClick={props.onClose}>Cancel</Button>
      </SaveBar>
    </GmPage>
  );
}

function ScheduleRow(props: { row: { schedule: EffectiveSchedule; over: string[] }; view: RoutineGmView; now: number; busy: boolean; onOwn(): void; send(op: EditOp, done: string): void }) {
  const { schedule, over } = props.row;
  const { view } = props;
  const change = schedule.chat;
  const off = change !== null && "off" in change;
  const target = targetWords(schedule.target);
  return (
    <ActionRow
      title={`${target.charAt(0).toUpperCase()}${target.slice(1)}`}
      subtitle={
        <Lines
          lines={[
            `${ownerWords(schedule.owner)} · ${sourceWords(schedule.source, props.now)}`,
            `${EVERY[schedule.recurrence.every]}, ${schedule.slots.length} ${schedule.slots.length === 1 ? "slot" : "slots"}`,
            change === null ? null : "off" in change ? `Switched off for them ${untilWords(change.until, props.now)}` : "Their own version in this chat",
            over.length === 0 ? null : `Over ${over.map((id) => id.replace(/_/g, " ")).join(", ")}`,
          ]}
        />
      }
      id={schedule.schedule}
      value={off ? <Badge tone="warn">Off</Badge> : change === null ? undefined : <Badge tone="accent">Changed</Badge>}
      actions={
        <>
          <Button size="sm" variant="secondary" disabled={props.busy} onClick={props.onOwn}>
            Their own version
          </Button>
          {off ? null : (
            <Button size="sm" variant="secondary" disabled={props.busy} onClick={() => props.send(scheduleOffOp(view.entity, schedule.schedule, null), `The schedule for ${target} is off for ${view.name} in this chat.`)}>
              Switch off
            </Button>
          )}
          {change === null ? null : (
            <Button size="sm" variant="ghost" disabled={props.busy} onClick={() => props.send(dropScheduleOp(view.entity, schedule.schedule), `Dropped this chat's change to the schedule for ${target} for ${view.name}.`)}>
              Drop the change
            </Button>
          )}
        </>
      }
    />
  );
}

// ---------------------------------------------------------------- what the story established

function StoryHolds(props: { holds: readonly StoryHoldView[]; now: number }) {
  if (props.holds.length === 0) return null;
  return (
    <Section title="What the story established">
      <span class="lre-field-help">Where they are or what they do that their routine yields to.</span>
      <ActionRows label="What the story established">
        {props.holds.map((hold, i) => (
          <ActionRow key={`${hold.field}:${i}`} title={hold.label} subtitle={`${HOLD_BY[hold.by]} · ${untilWords(hold.until, props.now)}`} />
        ))}
      </ActionRows>
    </Section>
  );
}

function Invitations(props: { view: RoutineGmView }) {
  const { made, received } = props.view.invitations;
  if (made.length === 0 && received.length === 0) return null;
  const rows = (list: readonly InvitationView[], who: (i: InvitationView) => string, label: string) =>
    list.length === 0 ? null : (
      <ActionRows label={label}>
        {list.map((i) => (
          <ActionRow key={i.key} title={i.text} subtitle={<Lines lines={[`${who(i)} · ${i.when}${i.placeName === null ? "" : ` · ${i.placeName}`}`, invitationGround(i.origin), i.status === "planned" ? "Still to come today" : null]} />} />
        ))}
      </ActionRows>
    );
  return (
    <Section title="Invitations">
      {rows(props.view.invitations.made, (i) => `To ${i.guests.length === 1 ? "one guest" : `${i.guests.length} guests`}`, "Invitations they made")}
      {rows(props.view.invitations.received, (i) => `From ${i.hostName}`, "Invitations they had")}
    </Section>
  );
}

// ---------------------------------------------------------------- one person

function Person(props: RoutinesProps & { entity: EntityId; changed: readonly RoutineChangeSummary[]; bump(): void }) {
  const { editor, entity } = props;
  const now = useView()?.hud?.clock.minutes ?? 0;
  const [day, setDay] = useState<number | undefined>(undefined);
  const [again, setAgain] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const read = useRoutine(props.chat, day === undefined ? { op: "day", entity, view: "gm" } : { op: "day", entity, view: "gm", day }, [editor.reloadKey, again]);
  const send = (op: EditOp, done: string) => {
    void editor.edit([op], done).then((applied) => {
      if (!applied) return;
      setAgain((n) => n + 1);
      props.bump();
    });
  };
  const back = <Button onClick={() => props.open(null)}>Back to Routines</Button>;
  if (read === undefined) return <Empty icon="hourglass">Reading their routine…</Empty>;
  const view = read?.gm;
  if (view === undefined) {
    return (
      <Banner tone="warn" icon="alert" title="Their routine could not be read" actions={back}>
        <span>{`Nothing was read for ${nameOf(editor.gm, entity)}: they may not be a person in this chat's world.`}</span>
      </Banner>
    );
  }
  const name = (id: string): string => nameOf(editor.gm, id);
  const busy = editor.busy;
  const binding = bindingOf(view.follow.role, view.follow.mode, view.planned);
  const summary = props.changed.find((s) => s.entity === entity);
  const story = storyChanges(view, summary);
  const schedule = editing === null ? undefined : view.schedules.find((s) => s.schedule === editing);
  if (schedule !== undefined) return <OwnSchedule key={schedule.schedule} view={view} schedule={schedule} busy={busy} onClose={() => setEditing(null)} send={send} />;
  return (
    <GmPage name="routines-person" title={view.name} subtitle={BINDING_LABEL[binding]} backLabel="Back to Routines" onBack={() => props.open(null)} actions={<SheetLink entity={entity} />}>
      <Section title="How much it binds them">
        <div class="lre-gm-routines-binding">
          {bindingNote(view).map((line, i) => (
            <p key={i} class="lre-gm-note">
              {line}
            </p>
          ))}
        </div>
        {view.tier === null ? null : <Badge tone="neutral">{`Closeness: ${TIER_LABEL[view.tier]}`}</Badge>}
        {summary === undefined ? null : <Badge tone="accent">{CHANGED_LABEL[changedBy(summary) ?? "gm"]}</Badge>}
      </Section>
      <FollowForm view={view} busy={busy} send={send} />
      <DaySection view={view} name={name} busy={busy} onDay={setDay} />
      <Section title="Their routine's blocks">
        <span class="lre-field-help">What their routine has, most specific owner first. Switching a block off, or dropping this chat's change, is your own edit and applies from now on.</span>
        {view.blocks.length === 0 ? (
          <p class="lre-gm-none">They have no routine blocks.</p>
        ) : (
          <ActionRows label="Their routine's blocks">
            {view.blocks.map((block) => (
              <BlockRow key={block.block.id} block={block} view={view} now={now} name={name} busy={busy} send={send} />
            ))}
          </ActionRows>
        )}
      </Section>
      <Section title="Their schedules">
        <span class="lre-field-help">The schedules that reach them. Their own version of one is for this chat only.</span>
        {scheduleRows(view).length === 0 ? (
          <p class="lre-gm-none">No schedule reaches them.</p>
        ) : (
          <ActionRows label="Their schedules">
            {scheduleRows(view).map((row) => (
              <ScheduleRow key={row.schedule.schedule} row={row} view={view} now={now} busy={busy} onOwn={() => setEditing(row.schedule.schedule)} send={send} />
            ))}
          </ActionRows>
        )}
      </Section>
      {story.length === 0 ? null : (
        <Section title="Changed by the story">
          <ActionRows label="Changed by the story">
            {story.map((change) => (
              <ActionRow
                key={`${change.kind}:${change.id}`}
                title={change.kind === "block" ? (change.block === null || isOff(change.block.block) ? (change.label ?? change.id) : change.block.block.label) : targetWords(change.schedule?.target ?? change.id)}
                subtitle={`${change.kind === "block" ? "A block of their routine" : "A schedule"} · ${sourceWords({ ...change.source, label: storySourceLabel(change.source) }, now)}${change.off ? " · switched off" : ""}`}
              />
            ))}
          </ActionRows>
        </Section>
      )}
      <StoryHolds holds={view.story} now={now} />
      <Invitations view={view} />
    </GmPage>
  );
}

// ---------------------------------------------------------------- the list

function RoutineList(props: RoutinesProps & { changed: readonly RoutineChangeSummary[] }) {
  const { editor } = props;
  const [query, setQuery] = useState("");
  const roles = new Map(editor.gm.routineRoles.map((r) => [r.entity, r.role]));
  const q = query.trim().toLowerCase();
  const people = editor.gm.entities
    .filter((e) => e.person && !e.pov && !e.gone && (q === "" || e.name.toLowerCase().includes(q) || e.id.toLowerCase().includes(q)))
    .map((e) => ({ entity: e, changed: changedBy(props.changed.find((s) => s.entity === e.id)), role: roles.get(e.id) }))
    .sort((a, b) => Number(b.changed !== null) - Number(a.changed !== null) || a.entity.name.localeCompare(b.entity.name));
  return (
    <Section title="Everyone's routine">
      <span class="lre-field-help">Open someone to see how their routine binds them in this chat, their day, and to change it. Those this chat changed come first.</span>
      <SearchField label="Search by name" placeholder="Search by name" value={query} status={`${people.length} found`} onInput={setQuery} />
      {people.length === 0 ? (
        <p class="lre-gm-none">{q === "" ? "No one in this chat's world has a routine to show." : "Nothing by that name."}</p>
      ) : (
        <List>
          {people.map(({ entity, changed, role }) => (
            <ListRow
              key={entity.id}
              row={entity.id}
              id={entity.id}
              title={entity.name}
              subtitle={[changed === null ? null : CHANGED_LABEL[changed], role === undefined ? null : `Role set for this chat: ${ROUTINE_ROLE_LABEL[role]}`].filter((part) => part !== null).join(" · ") || undefined}
              badge={changed === null ? undefined : <Badge tone="accent">Changed</Badge>}
              chevron
              onClick={() => props.open(entity.id)}
            />
          ))}
        </List>
      )}
    </Section>
  );
}

/** The section: the list, or the person the address names. */
export function RoutinesSection(props: RoutinesProps) {
  const [again, setAgain] = useState(0);
  const changed = useRoutine(props.chat, { op: "changed" }, [props.editor.reloadKey, again]);
  const summaries = changed?.changed ?? [];
  if (props.id !== null) return <Person {...props} entity={props.id} changed={summaries} bump={() => setAgain((n) => n + 1)} />;
  return (
    <div class="lre-stack" data-lre-gm-routines>
      <RoutineList {...props} changed={summaries} />
    </div>
  );
}
