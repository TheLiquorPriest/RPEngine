// Standing sessions & Housekeeping now on the Sessions page (`4.01-means.md` §1.5, §6.2;
// `4.01-crossing.md` §3; `4.01-tasks.md` §4.60 (b)-(d), §5.3):
// each standing session named by whom it plays (with Cast sheet link) or by its lane, showing what
// it is doing, its token size against tellTokens, its largest held items, and when it last put itself
// in order, with presses (Speak to it, Ask it to put itself in order, Let go…, Hand off…, Pause,
// Resume, Stop); and Housekeeping now for the whole chat (By hand / By each session).

import { useState } from "preact/hooks";
import type {
  HousekeepingPreviewReply,
  HousekeepingReply,
  StandingHoldingReply,
  StandingSessionSummary,
} from "../../../shared/api";
import { sessionDisplayName } from "../../../shared/session-name";
import { Badge, Banner, Button, Section } from "../../../frontend/components";
import { useApp } from "../../app";
import { replyOf } from "../../client";
import { counted, errorWords, num, when } from "../../words";

/** Exact §5.3 wording for the Hand off… prompt. */
export const HANDOFF_PROMPT = "Everything after its opening leaves its window and comes back by name. Leave it a note of what it should know.";

/** Exact §5.3 wording for Housekeeping now by hand. */
export const HOUSEKEEPING_BY_HAND_WORDS =
  "Lets go of every earlier piece of each session's work to a line that names it. Each comes back whole by its name, and a person can read what reached them in it. No model is called.";

/** Exact §5.3 additional sentence after an update where pre-update pieces exist. */
export const HOUSEKEEPING_AFTER_UPDATE_WORDS = "This lets go of everything played before the update, the open scene among it.";

/** Formats a session's size line per §5.3: `"Holds {tokens} tokens"` + optional `", told at {tell}"`. */
export function sessionSizeWords(session: Pick<StandingSessionSummary, "tokens" | "tellTokens">): string {
  const base = `Holds ${num(session.tokens)} tokens`;
  return session.tellTokens === null ? base : `${base}, told at ${num(session.tellTokens)}`;
}

/** Formats a session's activity line per §5.3: `"Doing: {what}"` or `"At rest"`. */
export function sessionDoingWords(session: Pick<StandingSessionSummary, "atWork" | "doing">): string {
  if (!session.atWork) return "At rest";
  return `Doing: ${session.doing ?? "working"}`;
}

/** Formats a session's largest held items per §5.3: `"Largest: {things}"`. */
export function sessionLargestWords(largest: readonly { name: string; tokens: number }[]): string | null {
  if (largest.length === 0) return null;
  return `Largest: ${largest.map((i) => `${i.name} (${num(i.tokens)} tokens)`).join(", ")}`;
}

/** Formats when a session last put itself in order per §5.3: `"Last put itself in order: {when}"` or `"Never"`. */
export function sessionLastTidyWords(lastTidyAt: number | null): string {
  return `Last put itself in order: ${lastTidyAt === null ? "Never" : when(lastTidyAt)}`;
}

export interface StandingSessionCardProps {
  chat: string;
  session: StandingSessionSummary;
  onOpenCharacter?(characterId: string): void;
  onChanged(): void;
}

/** One standing session card on the Sessions page with all §5.3 fields and presses. */
export function StandingSessionCard(props: StandingSessionCardProps) {
  const app = useApp();
  const { chat, session } = props;
  const name = sessionDisplayName(session);
  const largestLine = sessionLargestWords(session.largest);

  const [panel, setPanel] = useState<"say" | "let_go" | "handoff" | null>(null);
  const [sayText, setSayText] = useState("");
  const [sayWake, setSayWake] = useState(false);
  const [sayUrgent, setSayUrgent] = useState(session.atWork);
  const [holding, setHolding] = useState<StandingHoldingReply | null>(null);
  const [holdingLoading, setHoldingLoading] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [letGoNote, setLetGoNote] = useState("");
  const [letGoWhy, setLetGoWhy] = useState("");
  const [handoffNote, setHandoffNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const run = (label: string, work: () => Promise<string>): void => {
    if (busy !== null) return;
    setBusy(label);
    setFeedback(null);
    work().then(
      (msg) => {
        setBusy(null);
        setFeedback({ ok: true, text: msg });
        props.onChanged();
      },
      (error: unknown) => {
        setBusy(null);
        setFeedback({ ok: false, text: errorWords(error) });
      },
    );
  };

  const openLetGo = (): void => {
    if (panel === "let_go") {
      setPanel(null);
      return;
    }
    setPanel("let_go");
    setSelected(new Set());
    setHoldingLoading(true);
    app.client
      .call("GET /api/v1/chats/:chat/sessions/standing/:key/holding", { chat, key: session.key })
      .then(replyOf)
      .then(
        (data) => {
          setHolding(data);
          setHoldingLoading(false);
        },
        (error: unknown) => {
          setHoldingLoading(false);
          setFeedback({ ok: false, text: errorWords(error) });
        },
      );
  };

  const sendSay = (): void => {
    if (sayText.trim() === "") return;
    run("say", async () => {
      const res = replyOf(
        await app.client.call(
          "POST /api/v1/chats/:chat/sessions/standing/:key/say",
          { chat, key: session.key },
          { body: { text: sayText, wake: sayWake, urgent: sayUrgent } },
        ),
      );
      if (res.became !== null) {
        setSayText("");
        setPanel(null);
      }
      return res.became === null ? "Could not reach that session." : `Said to ${res.displayName} (${res.became}).`;
    });
  };

  const askTidy = (): void => {
    run("tidy", async () => {
      const res = replyOf(
        await app.client.call("POST /api/v1/chats/:chat/sessions/standing/:key/tidy", { chat, key: session.key }, { body: { how: "ask", preview: false } }),
      );
      return `Asked ${res.displayName} to put itself in order${res.became ? ` (${res.became})` : ""}.`;
    });
  };

  const sendLetGo = (): void => {
    const names = [...selected];
    if (names.length === 0) return;
    run("let_go", async () => {
      const res = replyOf(
        await app.client.call(
          "POST /api/v1/chats/:chat/sessions/standing/:key/let-go",
          { chat, key: session.key },
          {
            body: {
              names,
              ...(letGoNote.trim() === "" ? {} : { note: letGoNote.trim() }),
              ...(letGoWhy.trim() === "" ? {} : { why: letGoWhy.trim() }),
            },
          },
        ),
      );
      setPanel(null);
      setSelected(new Set());
      setLetGoNote("");
      setLetGoWhy("");
      if (!res.ok) return `Could not let go (${res.why ?? "not held"}${res.name ? `: ${res.name}` : ""}).`;
      return `Let go of ${counted(res.names?.length ?? 0, "item")} (${num(res.tokens ?? 0)} tokens).`;
    });
  };

  const sendHandoff = (): void => {
    run("handoff", async () => {
      const res = replyOf(
        await app.client.call(
          "POST /api/v1/chats/:chat/sessions/standing/:key/let-go",
          { chat, key: session.key },
          { body: { handoff: true, note: handoffNote.trim() } },
        ),
      );
      setPanel(null);
      setHandoffNote("");
      if (!res.ok) return `Could not hand off (${res.why ?? "failed"}).`;
      return `Handed ${res.displayName} off to a fresh window.`;
    });
  };

  const pauseOrResume = (go: boolean): void => {
    run(go ? "resume" : "pause", async () => {
      const res = replyOf(
        await app.client.call("POST /api/v1/chats/:chat/sessions/standing/:key/pause", { chat, key: session.key }, { body: { go } }),
      );
      if (go) return res.done ? `Resumed ${res.displayName}.` : `${res.displayName} was not paused.`;
      return res.done ? `Paused ${res.displayName}.` : `${res.displayName} was paused already.`;
    });
  };

  const stopSession = (): void => {
    run("stop", async () => {
      const res = replyOf(await app.client.call("POST /api/v1/chats/:chat/sessions/standing/:key/stop", { chat, key: session.key }));
      return res.done ? `Stopped ${res.displayName}.` : `${res.displayName} had no piece at work.`;
    });
  };

  const toggleItem = (itemName: string): void => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(itemName)) next.delete(itemName);
      else next.add(itemName);
      return next;
    });
  };

  return (
    <li class="rpe-entry lre-stack" data-standing-session={session.key}>
      <div class="lre-inline rpe-wrap">
        {session.characterId !== undefined && props.onOpenCharacter !== undefined ? (
          <Button size="sm" variant="ghost" onClick={() => props.onOpenCharacter?.(session.characterId!)} data-sheet-link={session.characterId}>
            {name}
          </Button>
        ) : (
          <strong>{name}</strong>
        )}
        <Badge tone={session.state === "paused" ? "warn" : session.atWork ? "accent" : undefined}>{sessionDoingWords(session)}</Badge>
      </div>
      <p class="rpe-meta lre-num" data-session-size>{sessionSizeWords(session)}</p>
      {largestLine === null ? null : <p class="rpe-meta" data-session-largest>{largestLine}</p>}
      <p class="rpe-meta" data-session-last-tidy>{sessionLastTidyWords(session.lastTidyAt)}</p>

      <div class="lre-inline rpe-wrap" data-standing-presses>
        <Button size="sm" onClick={() => app.go({ page: "sessions", chat, at: ["actor", session.key, session.definition] })}>Open in Studio</Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            if (panel === "say") setPanel(null);
            else {
              setSayUrgent(session.atWork);
              setPanel("say");
            }
          }}
        >
          Speak to it
        </Button>
        <Button size="sm" variant="ghost" busy={busy === "tidy"} onClick={askTidy}>
          Ask it to put itself in order
        </Button>
        <Button size="sm" variant="ghost" onClick={openLetGo}>
          Let go…
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setPanel(panel === "handoff" ? null : "handoff")}>
          Hand off…
        </Button>
        {session.state === "paused" ? (
          <Button size="sm" busy={busy === "resume"} onClick={() => pauseOrResume(true)}>
            Resume
          </Button>
        ) : (
          <Button size="sm" variant="ghost" busy={busy === "pause"} onClick={() => pauseOrResume(false)}>
            Pause
          </Button>
        )}
        <Button size="sm" variant="danger" busy={busy === "stop"} onClick={stopSession}>
          Stop
        </Button>
      </div>

      {feedback === null ? null : <p class={feedback.ok ? "rpe-meta" : "lre-neg rpe-line"} data-session-feedback>{feedback.text}</p>}

      {panel === "say" ? (
        <div class="lre-stack" data-say-panel>
          <label class="lre-field">
            <span class="label">Your words to {name}</span>
            <textarea class="lre-input" rows={2} value={sayText} onInput={(e) => setSayText((e.currentTarget as HTMLTextAreaElement).value)} />
          </label>
          <label class="lre-inline">
            <input type="checkbox" checked={sayWake} onChange={(e) => setSayWake((e.currentTarget as HTMLInputElement).checked)} /> Wake it now
          </label>
          <label class="lre-inline">
            <input type="checkbox" checked={sayUrgent} onChange={(e) => setSayUrgent((e.currentTarget as HTMLInputElement).checked)} /> Urgent (deliver before next call while at work)
          </label>
          <div class="lre-inline">
            <Button size="sm" busy={busy === "say"} disabled={sayText.trim() === ""} onClick={sendSay}>
              Send
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPanel(null)}>
              Close
            </Button>
          </div>
        </div>
      ) : null}

      {panel === "let_go" ? (
        <div class="lre-stack" data-let-go-panel>
          {holdingLoading ? (
            <p class="lre-muted rpe-line">Reading what it holds…</p>
          ) : holding === null || holding.items.filter((i) => i.state === "carried").length === 0 ? (
            <p class="lre-muted rpe-line">Nothing carried to let go.</p>
          ) : (
            <>
              <ul class="rpe-plain lre-stack">
                {holding.items
                  .filter((i) => i.state === "carried")
                  .map((item) => (
                    <li key={item.name}>
                      <label class="lre-inline">
                        <input type="checkbox" checked={selected.has(item.name)} onChange={() => toggleItem(item.name)} />
                        <span>
                          <strong>{item.name}</strong> ({num(item.tokens)} tokens){item.what ? ` — ${item.what}` : ""}
                        </span>
                      </label>
                    </li>
                  ))}
              </ul>
              <label class="lre-field">
                <span class="label">Note (optional)</span>
                <input class="lre-input" type="text" value={letGoNote} onInput={(e) => setLetGoNote((e.currentTarget as HTMLInputElement).value)} />
              </label>
              <label class="lre-field">
                <span class="label">Why (optional)</span>
                <input class="lre-input" type="text" value={letGoWhy} onInput={(e) => setLetGoWhy((e.currentTarget as HTMLInputElement).value)} />
              </label>
              <div class="lre-inline">
                <Button size="sm" busy={busy === "let_go"} disabled={selected.size === 0} onClick={sendLetGo}>
                  Let go selected
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setPanel(null)}>
                  Close
                </Button>
              </div>
            </>
          )}
        </div>
      ) : null}

      {panel === "handoff" ? (
        <div class="lre-stack" data-handoff-panel>
          <p class="rpe-meta">{HANDOFF_PROMPT}</p>
          <label class="lre-field">
            <span class="label">Note</span>
            <textarea class="lre-input" rows={3} value={handoffNote} onInput={(e) => setHandoffNote((e.currentTarget as HTMLTextAreaElement).value)} />
          </label>
          <div class="lre-inline">
            <Button size="sm" busy={busy === "handoff"} onClick={sendHandoff}>
              Hand off
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPanel(null)}>
              Close
            </Button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

export interface HousekeepingViewProps {
  preview: HousekeepingPreviewReply;
  busy: "hand" | "ask" | null;
  result: HousekeepingReply | null;
  problem: string | null;
  onRun(how: "hand" | "ask"): void;
}

/** Pure presentational Housekeeping now panel (`4.01-tasks.md` §5.3 & `4.01-crossing.md` §3). */
export function HousekeepingView(props: HousekeepingViewProps) {
  const { preview } = props;
  if (preview.totalSessions === 0) return null;
  return (
    <Section id="housekeeping" title="Housekeeping now">
      <div class="lre-stack" data-housekeeping>
        <p class="rpe-line" data-housekeeping-summary>
          {`${num(preview.totalSessions)} ${preview.totalSessions === 1 ? "session holds" : "sessions hold"} ${num(preview.totalTokens)} tokens between them.`}
        </p>

        <div class="rpe-entry lre-stack" data-housekeeping-hand>
          <div class="lre-inline">
            <Button size="sm" busy={props.busy === "hand"} disabled={props.busy !== null} onClick={() => props.onRun("hand")}>
              By hand
            </Button>
          </div>
          <p class="rpe-meta">
            {HOUSEKEEPING_BY_HAND_WORDS}
            {preview.afterUpdate ? ` ${HOUSEKEEPING_AFTER_UPDATE_WORDS}` : ""}
          </p>
        </div>

        <div class="rpe-entry lre-stack" data-housekeeping-ask>
          <div class="lre-inline">
            <Button size="sm" variant="ghost" busy={props.busy === "ask"} disabled={props.busy !== null} onClick={() => props.onRun("ask")}>
              By each session
            </Button>
          </div>
          <p class="rpe-meta">
            {`Asks each session to put itself in order: it keeps what stayed with it and lets the rest go with its own notes. About ${num(preview.askEstimate.calls)} calls, and about ${num(preview.askEstimate.tokens)} tokens sent.`}
          </p>
        </div>

        {props.problem === null ? null : (
          <Banner tone="neg" icon="alert" title="Housekeeping did not finish">
            <span>{props.problem}</span>
          </Banner>
        )}

        {props.result === null ? null : (
          <Banner tone="info" icon="check" title={props.result.how === "hand" ? "Housekeeping by hand finished" : "Asked each session to put itself in order"}>
            <span>
              {props.result.how === "hand"
                ? `Processed ${counted(props.result.results?.length ?? 0, "session")} with no model calls.`
                : `Dispatched tidy to ${counted(props.result.results?.length ?? 0, "session")} (people first, then heads, the Author last).`}
            </span>
          </Banner>
        )}
      </div>
    </Section>
  );
}
