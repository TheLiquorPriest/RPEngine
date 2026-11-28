// GM → Time (plan §14, the GM view; DESIGN §9.2): the chat's clock as the state view has it, and the time controls in one place, each sent as
// the HUD's Pause clock is: a marker of kind time (`POST /time`), recorded at once as your own edit from now on. A press says what it did and
// offers its Undo (`POST /edits/:edit/undo`). A timelapse is the palette's, on Play → Now; what a chat plays by is World → For this chat.

import type { ComponentChildren } from "preact";
import { useEffect, useId, useState } from "preact/hooks";
import { useApp, useView } from "../../../frontend/app";
import { Badge, Banner, Button, Empty, Field, Seg, Section, Stat, useBusy } from "../../../frontend/components";
import { humanize } from "../../../frontend/format";
import { ActionRow, ActionRows } from "../../../frontend/gm/ui";
import { timeMarker } from "../../../frontend/requests";
import type { JsonValue } from "../../../shared/json";
import type { InterruptPolicy } from "../../../shared/ids";
import { INTERRUPT_CLASSES } from "../../../shared/ids";
import type { TimeControl, TimeScope } from "../../../shared/ledger";
import { SPEED_ACTIVITIES, SPEED_DEFAULT, TIME_BOUNDS } from "../../../shared/time-reach";
import type { ControlsView } from "../../../shared/state-view";
import type { GmPageSection, GmSectionView } from "./section";

type TimeControls = ControlsView["time"];

/** What one press did: its words and the edit that takes it back (null when it changed nothing). */
interface Pressed {
  text: string;
  undo: string | null;
}

const MONTAGE: readonly { value: TimeControls["montage"]; label: string }[] = [
  { value: "key", label: "Key moments" },
  { value: "day", label: "A day at a time" },
  { value: "week", label: "A week at a time" },
];

const POLICY: readonly { value: InterruptPolicy; label: string }[] = [
  { value: "stop", label: "Stops it" },
  { value: "note", label: "Notes it" },
  { value: "ignore", label: "Ignores it" },
];

/** What a policy does to a skip, as the notice words it after "<class> ". */
const POLICY_DONE: Readonly<Record<InterruptPolicy, string>> = { stop: "now stops a skip", note: "is now noted and the skip goes on", ignore: "is now ignored during a skip" };

const MODE: readonly { value: "offer" | "auto"; label: string }[] = [
  { value: "offer", label: "Offer a skip" },
  { value: "auto", label: "Skip on its own" },
];

/** A number to type and Set, with the engine's range beside it as advice: the engine keeps the value inside it. */
function NumberSet(props: { label: string; value: number; range: readonly [number, number]; step?: number; unit?: string; busy: boolean; onSet(to: number): void }) {
  const id = useId();
  const [text, setText] = useState(String(props.value));
  useEffect(() => setText(String(props.value)), [props.value]);
  const to = Number(text);
  const ok = text.trim() !== "" && Number.isFinite(to);
  return (
    <Field label={props.label} help={`RPE keeps it between ${props.range[0]} and ${props.range[1]}${props.unit === undefined ? "" : ` ${props.unit}`}.`} for={id}>
      <div class="lre-inline">
        <input id={id} class="lre-input" type="number" step={props.step ?? 1} value={text} onInput={(event) => setText(event.currentTarget.value)} />
        <Button size="sm" disabled={!ok || props.busy || to === props.value} onClick={() => props.onSet(to)}>
          Set
        </Button>
      </div>
    </Field>
  );
}

/** One activity's Speed through: whether a long one is offered as a skip or runs on its own, and from how many minutes. */
function SpeedRow(props: { activity: string; now: { mode: "offer" | "auto"; thresholdMinutes: number }; busy: boolean; send(activity: string, to: { mode: "offer" | "auto"; thresholdMinutes: number }): void }) {
  const { activity, now } = props;
  const [mode, setMode] = useState(now.mode);
  useEffect(() => setMode(now.mode), [now.mode]);
  return (
    <div class="lre-stack" data-lre-speed={activity}>
      <h4 class="rpe-caption">{humanize(activity)}</h4>
      <Seg<"offer" | "auto">
        label={`${humanize(activity)}: what a long one does`}
        value={mode}
        options={MODE}
        disabled={props.busy}
        onChange={(next) => {
          setMode(next);
          props.send(activity, { mode: next, thresholdMinutes: now.thresholdMinutes });
        }}
      />
      <NumberSet label="Past how many minutes" value={now.thresholdMinutes} range={TIME_BOUNDS.thresholdMinutes} unit="minutes" busy={props.busy} onSet={(thresholdMinutes) => props.send(activity, { mode, thresholdMinutes })} />
    </div>
  );
}

function Controls(props: { time: TimeControls; busy: boolean; send(control: TimeControl, scope: TimeScope, to: JsonValue, text: string): void }) {
  const { time, busy, send } = props;
  const all: TimeScope = { all: true };
  const scenes = [...new Set([...Object.keys(time.sceneTicks), time.sceneType])].sort((a, b) => a.localeCompare(b));
  const activities = [...new Set([...SPEED_ACTIVITIES, ...Object.keys(time.speedThrough)])];
  return (
    <>
      <Section title="Pace">
        <NumberSet label="Time scale" value={time.scale} range={TIME_BOUNDS.scale} step={0.25} unit="times" busy={busy} onSet={(to) => send("scale", all, to, `Set the time scale to ${to}×.`)} />
        <span class="lre-field-help">How fast the clock runs against what happens: 1 is the usual pace, 2 twice as fast.</span>
      </Section>
      <Section title="Minutes a turn takes">
        <span class="lre-field-help">By kind of scene. A turn in that scene moves the clock this many minutes, times the time scale.</span>
        <ActionRows label="Minutes a turn takes, by kind of scene">
          {scenes.map((scene) => (
            <ActionRow key={scene} title={humanize(scene)} value={scene === time.sceneType ? <Badge tone="accent">This scene</Badge> : undefined}>
              <NumberSet label={`Minutes in ${humanize(scene).toLowerCase()}`} value={time.sceneTicks[scene] ?? time.sceneTicks[time.sceneType] ?? 0} range={TIME_BOUNDS.tick} unit="minutes" busy={busy} onSet={(to) => send("tick", { sceneType: scene }, to, `A turn in ${humanize(scene).toLowerCase()} now takes ${to} minutes.`)} />
            </ActionRow>
          ))}
        </ActionRows>
      </Section>
      <Section title="What stops a time skip">
        <span class="lre-field-help">When one of these comes due during a skip: it stops the skip, is noted and the skip goes on, or is ignored.</span>
        <ActionRows label="What stops a time skip">
          {INTERRUPT_CLASSES.map((cls) => (
            <ActionRow key={cls} title={humanize(cls)}>
              <Seg<InterruptPolicy> label={`${humanize(cls)} during a skip`} value={time.interrupts[cls]} options={POLICY} disabled={busy} onChange={(to) => send("interrupt", { interrupt: cls }, to, `${humanize(cls)} ${POLICY_DONE[to]}.`)} />
            </ActionRow>
          ))}
        </ActionRows>
      </Section>
      <Section title="Speed through">
        <span class="lre-field-help">What a long activity does: past its length it is offered as a skip, or the clock runs through it on its own.</span>
        {activities.map((activity) => (
          <SpeedRow key={activity} activity={activity} now={Object.hasOwn(time.speedThrough, activity) ? (time.speedThrough[activity] ?? SPEED_DEFAULT) : SPEED_DEFAULT} busy={busy} send={(name, to) => send("speed_through", { activity: name }, to, `${humanize(name)}: a long one ${to.mode === "auto" ? "now runs on its own" : "is now offered as a skip"}, past ${to.thresholdMinutes} minutes.`)} />
        ))}
      </Section>
      <Section title="How a skip is told">
        <Seg<TimeControls["montage"]> label="How a skip is told" value={time.montage} options={MONTAGE} disabled={busy} onChange={(to) => send("montage", all, to, `A skip is now told as ${MONTAGE.find((m) => m.value === to)?.label.toLowerCase() ?? to}.`)} />
      </Section>
      <Section title="How much a skip works out">
        <span class="lre-field-help">The most one skip works out: people-days of everyone's days, and changes it records.</span>
        <NumberSet label="People-days" value={time.unitCap.agentDays} range={TIME_BOUNDS.agentDays} unit="days" busy={busy} onSet={(agentDays) => send("unit_cap", all, { agentDays, events: time.unitCap.events }, `A skip now works out at most ${agentDays} people-days.`)} />
        <NumberSet label="Changes" value={time.unitCap.events} range={TIME_BOUNDS.events} unit="changes" busy={busy} onSet={(events) => send("unit_cap", all, { agentDays: time.unitCap.agentDays, events }, `A skip now records at most ${events} changes.`)} />
      </Section>
    </>
  );
}

function Time(props: GmSectionView): ComponentChildren {
  const app = useApp();
  const view = useView();
  const [busy, run] = useBusy();
  const [pressed, setPressed] = useState<Pressed | null>(null);
  const clock = view?.hud?.clock ?? null;
  const time = view?.controls?.time ?? null;
  const send = (control: TimeControl, scope: TimeScope, to: JsonValue, text: string) =>
    run(async () => {
      const result = await app.request(timeMarker(props.chat, control, scope, to));
      if (result === null) return;
      if (result.undo === undefined || result.undo === null) {
        setPressed(null);
        app.toast("Nothing changed: it is so already.");
      } else setPressed({ text, undo: result.undo });
    });
  const undo = (edit: string) =>
    run(async () => {
      const said = await app.request({ type: "lre.chip", chatId: props.chat, chip: edit, choice: "undo" });
      if (said === null) return;
      setPressed(null);
      app.toast(said.said !== undefined && said.said !== "" ? said.said : said.applied ? "Took the change back." : "Nothing was taken back.");
    });
  if (clock === null || time === null) return <Empty icon="clock">This chat plays no world, so it has no clock.</Empty>;
  const stopped = clock.paused;
  return (
    <div class="lre-stack" data-lre-gm-time>
      {pressed === null ? null : (
        <Banner
          tone="info"
          icon="check"
          title={pressed.text}
          actions={
            <>
              <Button size="sm" variant="secondary" icon="undo" disabled={busy} onClick={() => pressed.undo !== null && undo(pressed.undo)}>
                Undo
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setPressed(null)}>
                Dismiss
              </Button>
            </>
          }
        />
      )}
      <Section title="The clock" aside={stopped ? <Badge tone="warn">Paused</Badge> : null}>
        <Stat label={clock.dayPart === "" ? "Now" : clock.dayPart} value={<span class="lre-num">{clock.scale !== 1 ? `${clock.label} ${clock.scale}×` : clock.label}</span>} />
        <div class="lre-inline">
          <Button icon={stopped ? "play" : "pause"} busy={busy} onClick={() => send("pause", { all: true }, !stopped, stopped ? "Resumed the clock." : "Paused the clock.")}>
            {stopped ? "Resume clock" : "Pause clock"}
          </Button>
          <Button variant="primary" icon="fast-forward" onClick={() => props.page({ page: "play", chat: props.chat })}>
            Timelapse, on Play
          </Button>
          <Button variant="ghost" icon="sliders" onClick={() => props.page({ page: "world", chat: props.chat })}>
            World, for this chat
          </Button>
        </div>
        <span class="lre-field-help">Each control below is your own edit, from now on, and you can undo it. A timelapse is the actions sheet's Timelapse on Play → Now; how closely life is worked out, what a claim does and when a check rolls are on World, under For this chat.</span>
      </Section>
      <Controls time={time} busy={busy || props.editor.busy} send={send} />
    </div>
  );
}

export const section: GmPageSection = {
  id: "time",
  title: "Time",
  order: 70,
  parts: [],
  component: Time,
};
