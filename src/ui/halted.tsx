// A turn that stopped before it finished and whose work can be gone on with (patch 3.2.1.3.06), as the line under its reply and its
// Turn page offer it: why it stopped (a failure in its own words, a provider's refusal with the provider's words and category, a stop,
// a limit, a restart), what work stands, and what can be done: Resume as it stood; Resume on another connection, model or effort; from
// an earlier point, what its tools wrote after it standing; with more of a limit it reached; Discard this attempt, which says in place
// what it drops before it does; and, as ever, a swipe for a new attempt or a delete. While the Assistant tries it first, that is said,
// with its job. The words are the page's own; a press goes to the turn's routes (`go-on`, `let-go`).

import { useState } from "preact/hooks";
import { Button } from "../frontend/components";
import type { ConnectionShown, Effort, GoOnAsk, GoOnReply, HaltedTurn, ResumePoint, TurnMore } from "../shared/api";
import { replyOf, type RpeClient } from "./client";
import { EffortSelect, effortsForModel, ModelPicker, type ModelPickerModel } from "./model-picker";
import { replyErrorWords } from "./live/turn-words";
import { clock, counted, duration, errorWords, limitCount, limitName, num } from "./words";

/** The line that heads the offer: why the turn stopped before it finished. */
export function haltedHead(h: HaltedTurn): string {
  switch (h.cause) {
    case "failed": {
      if (h.error?.broke?.failure === "refused") return `This turn stopped before it finished: the model's provider refused a request under its own policy${h.error.broke.connection === undefined ? "" : `, on ${h.error.broke.connection}`}.`;
      const said = h.error === undefined ? null : replyErrorWords({ ...h.error, detail: undefined }, "failed");
      return `This turn stopped before it finished: ${said === null ? "a model call failed after its tries." : `${said.charAt(0).toLowerCase()}${said.slice(1)}`}`;
    }
    case "stopped":
      return "This turn was stopped before it finished.";
    case "limit":
      return h.limit === undefined ? "This turn stopped at one of your limits." : `This turn stopped at your limit on ${limitName(h.limit)}: ${limitCount(h.limit)}.`;
    case "restart":
      return "RPE restarted while this turn ran.";
  }
}

/** The error's own words, quoted: the provider's for a refusal, with its category; null where it gave none. */
export function haltedQuote(h: HaltedTurn): string | null {
  const detail = h.error?.detail;
  if (detail === undefined || detail.trim() === "") return null;
  const category = h.error?.broke?.category;
  return `“${detail}”${category === undefined ? "" : ` (its category: ${category})`}`;
}

/** What work stands, so the choice is an informed one. */
export function haltedWork(h: HaltedTurn): string {
  const shown = h.shown.trim() === "" ? 0 : h.shown.trim().split(/\s+/).length;
  return `Its work is kept: ${counted(h.calls, "call")} over ${duration(h.ms)}, ${num(h.usage.input)} tokens sent${shown === 0 ? "" : `; ${counted(shown, "word")} of the reply went out`}.${h.whole ? "" : " Its work is rebuilt without the agents' thinking."}`;
}

/** A point to go back to: its call, when, and the tools it called. */
export function pointWords(p: ResumePoint): string {
  return `Call ${p.call} · ${clock(p.at)} · ${p.tools.length === 0 ? "wrote" : p.tools.join(", ")}`;
}

/** What Discard this attempt does, said in place before it does it. */
export function discardWords(h: HaltedTurn): string {
  return h.shown === "" ? "Discarding drops this turn's work and its changes that were not yet applied." : "Discarding ends this offer: the reply as far as it went out, and its changes, stand.";
}

export const START_OVER = "Or start over as before: swipe this reply for a new attempt, or delete it.";
export const POINT_NOTE = "What its tools wrote after the point you pick stays written.";

/** What a press to go on did, in words. */
export function goOnWords(answer: GoOnReply): string {
  if ("started" in answer) return answer.started.shown === "keep" ? "Going on with this turn: the rest of the reply is written after what went out." : "Going on with this turn: the reply is written again, whole.";
  switch (answer.refused) {
    case "none":
      return "Nothing of this turn can be gone on with any more.";
    case "left":
      return "This turn can no longer be gone on with: it left the chat's path, or a later run took its place.";
    case "running":
      return "A run of this chat is under way: go on with the turn when it has ended.";
    case "asked":
      return "Going on with a turn of this chat was asked already, and its reply is on its way.";
    case "point":
      return `The turn has no call ${answer.call} to go back to.`;
    case "not-started":
      return `Lumiverse did not start the reply: ${answer.words}`;
  }
}

/** The efforts a lead can be set to think at. */
export const EFFORTS: readonly Effort[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** The more of the turn's limits each limit reached takes, and its label. */
const MORE_FIELDS: readonly (readonly [keyof TurnMore, string])[] = [
  ["calls", "Calls"],
  ["tokensIn", "Tokens sent"],
  ["tokensOut", "Tokens written"],
  ["toolRounds", "Rounds of tool calls"],
  ["seconds", "Seconds"],
];

/** The field of `more` a limit reached fills in, as much again as it allowed. */
function moreOf(h: HaltedTurn): Partial<Record<keyof TurnMore, string>> {
  const hit = h.limit;
  if (hit === undefined) return {};
  const key: keyof TurnMore | null = hit.limit === "time" ? "seconds" : hit.limit === "calls" || hit.limit === "tokensIn" || hit.limit === "tokensOut" || hit.limit === "toolRounds" ? hit.limit : null;
  return key === null ? {} : { [key]: String(hit.max) };
}

type Mode = "idle" | "on" | "points" | "discard";

export interface HaltedOfferProps {
  halted: HaltedTurn;
  chat: string;
  client: Pick<RpeClient, "call">;
  /** Opens the Jobs page at the Assistant's job that tries the turn; absent where no page can be opened. */
  onOpenJob?(job: string): void;
  /** The turn's page, where the offer is not on it already. */
  onOpenTurn?(): void;
  /** A press went through: the holder reads the offer again. */
  onDone?(): void;
}

/** The offer, as the line under a stopped turn's reply and its Turn page draw it. */
export function HaltedOffer(props: HaltedOfferProps) {
  const h = props.halted;
  const [mode, setMode] = useState<Mode>("idle");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [connections, setConnections] = useState<readonly ConnectionShown[] | null>(null);
  const [on, setOn] = useState<{ connection: string; model: string; effort: string }>({ connection: "", model: "", effort: "" });
  const [loadedModels, setLoadedModels] = useState<readonly ModelPickerModel[]>([]);
  const [more, setMore] = useState<Partial<Record<keyof TurnMore, string>>>(() => moreOf(h));
  const [steerText, setSteerText] = useState("");
  const quote = haltedQuote(h);
  const go = (ask: GoOnAsk): void => {
    setBusy(true);
    const trimmed = steerText.trim();
    const body: GoOnAsk = trimmed !== "" ? { ...ask, say: trimmed } : ask;
    props.client.call("POST /api/v1/chats/:chat/turns/:turn/go-on", { chat: props.chat, turn: h.turn }, { body }).then(replyOf).then(
      (answer) => {
        setBusy(false);
        setSaid(goOnWords(answer));
        if ("started" in answer) {
          setSteerText("");
          props.onDone?.();
        }
      },
      (error: unknown) => {
        setBusy(false);
        setSaid(errorWords(error));
      },
    );
  };
  const discard = (): void => {
    setBusy(true);
    props.client.call("POST /api/v1/chats/:chat/turns/:turn/let-go", { chat: props.chat, turn: h.turn }).then(
      () => {
        setBusy(false);
        setSaid("This attempt is discarded.");
        props.onDone?.();
      },
      (error: unknown) => {
        setBusy(false);
        setSaid(errorWords(error));
      },
    );
  };
  const openOn = (): void => {
    setMode("on");
    if (connections === null) props.client.call("GET /api/v1/connections", {}).then((list) => setConnections(list.connections), () => setConnections([]));
  };
  const moreAsk = (): TurnMore | null => {
    const out: TurnMore = {};
    for (const [key] of MORE_FIELDS) {
      const typed = more[key]?.trim() ?? "";
      if (typed === "") continue;
      const n = Number(typed);
      if (!Number.isInteger(n) || n < 1) return null;
      out[key] = n;
    }
    return out;
  };
  const resumeLabel = h.cause === "limit" ? "Resume with more" : "Resume";
  const plain = (): void => {
    if (h.cause !== "limit") return go({});
    const added = moreAsk();
    if (added === null) return setSaid("More of a limit is a whole number of at least one.");
    go({ more: added });
  };
  return (
    <div class="lre-stack" data-halted={h.turn}>
      <p class="rpe-line" data-halted-head>
        {haltedHead(h)}
      </p>
      {quote === null ? null : (
        <p class="rpe-meta" data-halted-quote>
          {quote}
        </p>
      )}
      <p class="rpe-meta" data-halted-work>
        {haltedWork(h)}
      </p>
      {h.tried === null ? null : (
        <p class="rpe-meta" data-halted-tried>
          The Assistant was started to look at why this turn stopped and to go on with it once.{" "}
          {props.onOpenJob === undefined ? null : (
            <Button size="sm" variant="ghost" onClick={() => props.onOpenJob?.(h.tried ?? "")}>
              Its job
            </Button>
          )}
        </p>
      )}
      {h.cause !== "limit" ? null : (
        <div class="lre-inline rpe-wrap" data-halted-more>
          {MORE_FIELDS.map(([key, label]) => (
            <label key={key} class="lre-field">
              <span class="label">{label}, more</span>
              <input class="lre-input" inputMode="numeric" value={more[key] ?? ""} onInput={(e) => setMore((held) => ({ ...held, [key]: (e.currentTarget as HTMLInputElement).value }))} />
            </label>
          ))}
        </div>
      )}
      <label class="lre-field" data-halted-steer>
        <span class="label">Steer the Author on resume (optional)</span>
        <textarea
          class="lre-input"
          rows={2}
          placeholder="Optional note the Author hears before resuming…"
          value={steerText}
          disabled={busy}
          onInput={(e) => setSteerText((e.currentTarget as HTMLTextAreaElement).value)}
        />
      </label>
      <div class="lre-inline rpe-wrap" data-halted-actions>
        <Button size="sm" variant="primary" busy={busy} onClick={plain}>
          {resumeLabel}
        </Button>
        <Button size="sm" disabled={busy} current={mode === "on"} onClick={() => (mode === "on" ? setMode("idle") : openOn())}>
          Resume on…
        </Button>
        {h.points.length === 0 ? null : (
          <Button size="sm" disabled={busy} current={mode === "points"} onClick={() => setMode(mode === "points" ? "idle" : "points")}>
            From an earlier point…
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy} current={mode === "discard"} onClick={() => setMode(mode === "discard" ? "idle" : "discard")}>
          Discard this attempt
        </Button>
        {props.onOpenTurn === undefined ? null : (
          <Button size="sm" variant="ghost" onClick={props.onOpenTurn}>
            Turn
          </Button>
        )}
      </div>
      {mode !== "on" ? null : (
        <div class="lre-inline rpe-wrap" data-halted-on>
          <label class="lre-field">
            <span class="label">Connection</span>
            <select class="lre-input" value={on.connection} onChange={(e) => setOn({ ...on, connection: (e.currentTarget as HTMLSelectElement).value })}>
              <option value="">{h.lead.connection}, as it ran</option>
              {(connections ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.model === undefined ? "" : ` · ${c.model}`}
                </option>
              ))}
            </select>
          </label>
          <div class="lre-field">
            <span class="label">Model</span>
            <ModelPicker
              client={props.client}
              connection={on.connection || h.lead.connection || "default"}
              useDefaultWhenEmpty
              value={on.model}
              placeholder={on.connection === "" ? h.lead.model : "the connection's own"}
              ariaLabel="Model"
              onModelsLoaded={setLoadedModels}
              onInput={(next) => setOn({ ...on, model: next })}
            />
          </div>
          <label class="lre-field">
            <span class="label">Effort</span>
            <EffortSelect
              value={on.effort}
              emptyLabel={h.lead.effort === undefined ? "as it ran" : `${h.lead.effort}, as it ran`}
              supported={effortsForModel(loadedModels, on.model)}
              onChange={(next) => setOn({ ...on, effort: next })}
            />
          </label>
          <Button
            size="sm"
            variant="primary"
            busy={busy}
            onClick={() => go({ ...(on.connection !== "" ? { connection: on.connection } : {}), ...(on.model.trim() !== "" ? { model: on.model.trim() } : {}), ...(on.effort !== "" ? { effort: on.effort as Effort } : {}) })}
          >
            Resume
          </Button>
        </div>
      )}
      {mode !== "points" ? null : (
        <div class="lre-stack" data-halted-points>
          <p class="rpe-meta">{POINT_NOTE}</p>
          {h.points.toReversed().map((p) => (
            <div key={p.call} class="lre-inline rpe-wrap" data-point={p.call}>
              <span class="rpe-line">{pointWords(p)}</span>
              <Button size="sm" busy={busy} onClick={() => go({ from: p.call })}>
                Resume from here
              </Button>
            </div>
          ))}
        </div>
      )}
      {mode !== "discard" ? null : (
        <div class="lre-inline rpe-wrap" data-halted-discard>
          <span class="rpe-line">{discardWords(h)}</span>
          <Button size="sm" variant="danger" busy={busy} onClick={discard}>
            Discard it
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setMode("idle")}>
            Keep it
          </Button>
        </div>
      )}
      {said === null ? null : (
        <p class="rpe-line" role="status" data-halted-said>
          {said}
        </p>
      )}
      <p class="rpe-meta">{START_OVER}</p>
    </div>
  );
}
