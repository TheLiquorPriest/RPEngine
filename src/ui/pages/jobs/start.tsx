// Start a job by hand (plan §13.5, R-27, AuUI-205): a definition from the agents route, a brief, the purpose it is started for where its definition names any
// (plan 3.2 §6.3), what it is given by name, and limits of its own (calls, tokens in, tokens out, tokens, time; each holds only where tighter than `jobs.run.*`),
// in the selected chat. Under the choice stands what the start would hand its agent by name, each with its size here now. It is his own job: what it records is his, placed
// before the next turn that begins after it ends. RPE's refusal (jobs off, a limit of the day reached, a bad limit) is shown in its words.

import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ChatsReply, JobLimits, JobView } from "../../../shared/api";
import { useApp } from "../../app";
import { Banner, Button } from "../../../frontend/components";
import { useJobRead, useJobRequest } from "./requests";
import { counted } from "../../words";

/** The limits a job may be given of its own: each by the key the route takes it under, and as its field is labelled. */
export const LIMIT_FIELDS = [
  ["calls", "Calls at most"],
  ["tokensIn", "Tokens in at most"],
  ["tokensOut", "Tokens out at most"],
  ["tokens", "Tokens in all at most"],
  ["time", "Seconds at most"],
] as const;

/** The limits he typed: a field left empty sets none; a whole number of at least one is kept; anything else is named, by its field's label. */
export function limitsOf(typed: Readonly<Record<string, string>>): { limits: JobLimits; bad: string[] } {
  const limits: Record<string, number> = {};
  const bad: string[] = [];
  for (const [key, label] of LIMIT_FIELDS) {
    const text = (typed[key] ?? "").trim();
    if (text === "") continue;
    const n = Number(text);
    if (Number.isInteger(n) && n >= 1) limits[key] = n;
    else bad.push(label);
  }
  return { limits, bad };
}

export function StartSection(props: { chat: string | null; chats: ChatsReply | null; problem: string | null; onClose(): void; onStarted(job: JobView): void }) {
  const app = useApp();
  const dialog = useRef<HTMLDialogElement>(null);
  const [chat, setChat] = useState(props.chat);
  const [query, setQuery] = useState("");
  const search = query.trim().toLowerCase();
  const chats = (props.chats?.chats ?? []).filter(row => (row.name || row.id).toLowerCase().includes(search));
  const agents = useJobRead(!chat ? null : signal => app.client.call("GET /api/v1/agents", {}, { signal, singleAttempt: true, query: { chat } }), [chat]);
  const handed = useJobRead(!chat ? null : signal => app.client.call("GET /api/v1/chats/:chat/given", { chat }, { signal, singleAttempt: true }), [chat]);
  useLayoutEffect(() => {
    const el = dialog.current!;
    const show = (visible: boolean) => {
      if (visible && !el.open) el.showModal();
      if (!visible && el.open) el.close();
    };
    const visible = app.client.visible;
    show(visible?.get() ?? true);
    const off = visible?.subscribe(show);
    return () => { off?.(); el.close(); };
  }, [app.client]);
  const [definition, setDefinition] = useState("");
  const [purpose, setPurpose] = useState("");
  const [brief, setBrief] = useState("");
  const [given, setGiven] = useState("");
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const request = useJobRequest();
  const [problem, setProblem] = useState<string | null>(null);
  const pick = (id: string | null) => {
    setChat(id);
    setDefinition("");
    setPurpose("");
    setGiven("");
    setProblem(null);
  };
  const start = (): void => {
    if (busy) return;
    if (!chat) return setProblem("Choose a chat for this job.");
    const { limits, bad } = limitsOf(typed);
    if (!chosen || chosen.off || agents.loading) return setProblem("Choose the agent that does the job.");
    if (brief.trim() === "") return setProblem("Say what the job is to do.");
    if (bad.length > 0) return setProblem(`A limit takes a whole number of at least one: ${bad.join(", ")}.`);
    setBusy(true);
    setProblem(null);
    const names = given.split(",").map((n) => n.trim()).filter((n) => n !== "");
    void request(signal => app.client.call("POST /api/v1/chats/:chat/jobs", { chat }, { signal, singleAttempt: true, body: { definition, brief, ...(names.length === 0 ? {} : { given: names }), ...(purpose === "" ? {} : { for: purpose }), ...(Object.keys(limits).length === 0 ? {} : { limits }) } }),
      (answer) => {
        setBusy(false);
        if (!answer?.job || answer.job.agent !== definition || answer.job.scope.chat !== chat) return setProblem("The start could not be confirmed. Check recent jobs before trying again.");
        props.onStarted(answer.job);
      },
      words => {
        setBusy(false);
        setProblem(words);
      },
    );
  };
  const chosen = (agents.value?.agents ?? []).find((a) => a.name === definition);
  const purposes = Object.keys(chosen?.purposes ?? {});
  // What the start would hand its agent by name: its definition's list for the purpose chosen, or the one every start is given.
  const mine = handed.value?.definitions.find((d) => d.name === definition);
  const list = purpose === "" ? mine?.given : mine?.purposes.find((p) => p.name === purpose)?.given;
  const sized = (list ?? []).flatMap((g) => (g.tokens === null ? [] : [g.tokens]));
  return (
    <dialog ref={dialog} aria-label="Start a Job" onCancel={event => { event.preventDefault(); if (!busy) props.onClose(); }}
      style={{ width: "min(34rem, 94vw)", maxHeight: "88dvh", overflow: "hidden", background: "var(--lre-bar-bg)", color: "inherit", border: "1px solid var(--lre-hairline)", borderRadius: "1rem", padding: "1rem", boxShadow: "0 0 0 100vmax #0007" }}>
      <div class="lre-stack" style={{ maxHeight: "calc(88dvh - 2.25rem)" }}>
        <div class="lre-spread" style={{ flexShrink: 0 }}>
          <strong>Start a Job</strong>
          <Button size="sm" variant="ghost" disabled={busy} onClick={props.onClose}>Cancel</Button>
        </div>
        <div class="lre-stack" style={{ overflowY: "auto", padding: "0.2rem", minHeight: 0 }}>
          <label class="lre-field">
            <span class="label">Chat context</span>
            <input class="lre-input" type="search" placeholder="Search chats" disabled={busy} value={query} onInput={e => { setQuery(e.currentTarget.value); pick(null); }} />
          </label>
          <select class="lre-input" aria-label="Choose a chat" disabled={busy} value={chat ?? ""} onChange={e => pick(e.currentTarget.value || null)}>
            <option value="">{props.chats === null ? "Choose a chat" : chats.length ? "Select a chat" : "No matching chats"}</option>
            {chat && !chats.some(row => row.id === chat) && <option value={chat}>Current chat</option>}
            {chats.map(row => <option key={row.id} value={row.id}>{row.name || row.id}</option>)}
          </select>
          {props.problem && <p role="alert">{props.problem}</p>}
          {agents.problem && <p role="alert">{agents.problem}</p>}
          {handed.problem && <p role="alert">{handed.problem}</p>}

          <label class="lre-field">
            <span class="label">Agent</span>
            <select
              class="lre-input"
              disabled={busy || !chat || agents.loading}
              value={definition}
              onChange={(e) => {
                setDefinition((e.currentTarget as HTMLSelectElement).value);
                setPurpose("");
              }}
            >
              <option value="">choose an agent</option>
              {(agents.value?.agents ?? []).filter((a) => !a.off).map((a) => (
                <option key={a.name} value={a.name}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          {purposes.length === 0 ? null : (
            <label class="lre-field">
              <span class="label">Purpose</span>
              <select class="lre-input" data-purpose value={purpose} onChange={(e) => setPurpose((e.currentTarget as HTMLSelectElement).value)}>
                <option value="">Use default context</option>
                {purposes.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {definition === "" || list === undefined ? null : (
            <div class="lre-stack" data-would-hand>
              <span class="rpe-caption">Included context</span>
              {list.length === 0 ? <p class="lre-muted rpe-line">No named context included.</p> : null}
              <ul class="rpe-plain lre-stack">
                {list.map((g) => (
                  <li key={g.name} class="rpe-line" data-would-hand-name={g.name}>
                    <code>{g.name}</code> <span class="rpe-meta">{g.by === "rph" ? "measured at the run" : g.tokens === null ? "nothing provides it here now" : `${counted(g.tokens, "token")} here now`}</span>
                  </li>
                ))}
              </ul>
              {sized.length === 0 ? null : <p class="rpe-meta">{counted(sized.reduce((a, b) => a + b, 0), "token")} in the measured context.</p>}
            </div>
          )}
          <label class="lre-field">
            <span class="label">Brief</span>
            <textarea class="lre-input" rows={4} value={brief} onInput={(e) => setBrief((e.currentTarget as HTMLTextAreaElement).value)} />
          </label>
          <label class="lre-field">
            <span class="label">Extra context names, separated by commas</span>
            <input class="lre-input" value={given} spellcheck={false} onInput={(e) => setGiven((e.currentTarget as HTMLInputElement).value)} />
          </label>
          <details>
            <summary style={{ cursor: "pointer" }}>Optional Limits</summary>
            <div class="rpe-log-filters">
              {LIMIT_FIELDS.map(([key, label]) => (
                <label key={key} class="lre-field">
                  <span class="label">{label}</span>
                  <input class="lre-input" inputMode="numeric" value={typed[key] ?? ""} onInput={(e) => setTyped((held) => ({ ...held, [key]: (e.currentTarget as HTMLInputElement).value }))} />
                </label>
              ))}
            </div>
            <p class="rpe-meta">Leave fields blank to use the job limits in Settings. Smaller limits apply to this job only.</p>
          </details>
        </div>
        <div class="lre-inline">
          <Button variant="primary" busy={busy} disabled={!chat || !chosen} onClick={start}>
            Start job
          </Button>
        </div>
        {problem === null ? null : (
          <Banner tone="neg" icon="alert" title="Check this job">
            <span data-problem>{problem}</span>
          </Banner>
        )}
      </div>
    </dialog>
  );
}
