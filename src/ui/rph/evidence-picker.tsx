// 4.1.1 PLAN §2A. Insert only the exact revision references the user picked.
import { createPortal } from "preact/compat";
import { useEffect, useRef, useState } from "preact/hooks";
import { pathOf, type RpeClient } from "../client";
import { errorWords } from "../words";
import type { RphSessionClient } from "rp-harness/client";

export interface Evidence { type: string; id: string; rev: string; title?: string }

function label(item: Evidence) {
  const name = item.title || item.id.replace(/[-_]+/g, " ").replace(/\b\w/g, c => c.toUpperCase());
  return name + " · rev " + item.rev;
}

export const citation = (item: Evidence) => "[Evidence: " + label(item) + " · " + item.type + "/" + item.id + "]";

export type Pins = Map<number, Evidence[]>;

// The kit may open a child. Bind pins to that exact conversation and
// remove only acknowledged attachments, keeping edits made during send.
export function withEvidence(session: RphSessionClient, pins: Pins, refresh: () => void): RphSessionClient {
  return {
    ...session,
    async openChild(id) { return withEvidence(await session.openChild(id), pins, refresh); },
    async submit(input) {
      const id = input.conversationId ?? session.getSnapshot().view.conversation.id;
      const sent = pins.get(id);
      if (!sent?.length) return session.submit(input);
      const text = [input.text, ...sent.map(citation)].join("\n");
      const receipt = await session.submit({ ...input, text });
      if (receipt.conversationId === id) {
        pins.set(id, (pins.get(id) ?? []).filter(item => !sent.includes(item)));
        refresh();
      }
      return receipt;
    },
  };
}

export function EvidencePicker({ client, chat, pins, update }: {
  client: RpeClient; chat: string; pins: Evidence[]; update(next: Evidence[]): void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, toggle] = useState(false);
  const [items, setItems] = useState<Evidence[]>();
  const [picked, select] = useState(new Set<Evidence>());
  const [error, fail] = useState("");
  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    const path = pathOf("/api/v1/chats/:chat/evidence", { chat });
    fail("");
    setItems(undefined);
    select(new Set());
    client.rawJson<{ items: Evidence[] }>("GET", path, undefined, request.signal).then(
      reply => { if (!request.signal.aborted) setItems(reply.items); },
      e => { if (!request.signal.aborted) fail(errorWords(e)); },
    );
    return () => request.abort();
  }, [client, open, chat]);
  function insert() {
    const refs = new Map(pins.map(item => [citation(item), item]));
    for (const item of picked) refs.set(citation(item), item);
    update([...refs.values()]);
    toggle(false);
  }
  // The kit owns the input and draft. Mount only our own controls through
  // a Preact portal in the current desk’s composer, with a toolbar fallback.
  const composer = pins.length && anchor.current?.closest(".rpe-rph-desk")?.querySelector<HTMLElement>('[data-rph="composer"]');
  const chips = pins.length > 0 && <div class="rpe-pinned" aria-label="Pinned context">
      {pins.map(item => <button key={citation(item)} aria-label={"Remove " + label(item)}
        onClick={() => update(pins.filter(other => other !== item))}>{label(item)} ×</button>)}
    </div>;
  return <>
    {composer ? createPortal(chips, composer) : chips}
    <button ref={anchor} aria-expanded={open} onClick={() => toggle(!open)}>Pin Context</button>
    {open && <div class="rpe-pins" role="dialog" aria-label="Pin Context">
      <strong>Pin Context</strong>
      {error && <p role="alert">{error}</p>}
      {!items && !error && "Reading records…"}
      {items?.length === 0 && "No records available."}
      {items?.map(item => <label key={JSON.stringify(item)}>
        <input type="checkbox" checked={picked.has(item)} onChange={() => {
          const checked = !picked.has(item);
          select(previous => {
            const next = new Set(previous);
            if (checked) next.add(item);
            else next.delete(item);
            return next;
          });
        }} />
        <span>{label(item)} <small>{item.type}</small></span>
      </label>)}
      <button disabled={!picked.size} onClick={insert}>Pin records ({picked.size})</button>
      <button onClick={() => toggle(false)}>Close</button>
    </div>}
  </>;
}
