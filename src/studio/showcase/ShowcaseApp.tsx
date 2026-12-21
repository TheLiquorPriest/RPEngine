// Milestone A showcase (UX-SPEC §§1–4, 11–12). All edits are local to the
// illustrated sample. The same document and verb bindings drive preview and commit.
import { useEffect, useId, useMemo, useRef, useState } from "preact/hooks";
import { Dialog, ViewSpecRenderer, type Receipt, type ViewHost } from "../components";
import { PALETTES, VOICES, resolveDialogueStyle, type Ink, type Mode, type Voice } from "../tokens";
import type { HostSlot, ViewSpecDocument } from "../../blueprints/viewspec";
import { planChange, showcaseDocuments, slots, speaker } from "./fixtures";

function Compass() {
  return <svg width="28" height="28" viewBox="-18 -18 36 36" aria-hidden="true">
    <circle r="12" fill="none" stroke="currentColor" />
    {[0, 90, 180, 270].map(angle => <g transform={`rotate(${angle})`}>
      <path fill="currentColor" d="M0 -18L4 0H0ZM0 -6L10 -10L6 0Z" />
      <path stroke="currentColor" fill="none" d="M-4 0L0 -17" />
    </g>)}
    <circle r="2.6" fill="var(--bg-canvas)" />
  </svg>;
}

// Original two-ink woodcuts. The host resolves opaque plate IDs, never SVG from a Blueprint.
function Engraving({ plate }: { plate: string }) {
  const hatch = useId();
  const paper = "var(--bg-surface)", ink = "currentColor";
  const lighthouse = plate === "Beacon";
  return <svg class="engraving" aria-hidden="true" viewBox="0 0 480 174" preserveAspectRatio="xMidYMid slice">
    <defs><pattern id={hatch} width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(24)">
      <path d="M0 0V4" stroke={ink} stroke-width="1.6" />
    </pattern></defs>
    <path fill={paper} d="M0 0H480V174H0Z" />
    <circle cx="270" cy="78" r="55" fill="var(--accent)" opacity=".15" />
    {Array.from({ length: 42 }, (_, i) => <path d={`M270 17v-${6 + i % 4 * 3}`} stroke="var(--accent)" opacity=".6" transform={`rotate(${i * 360 / 42} 270 78)`} />)}
    <path fill={ink} opacity=".19" d="M0 60L88 117L162 78L193 108L228 98L270 120L364 71L410 80L480 47V126H0Z" />
    <path fill={`url(#${hatch})`} d="M0 40L80 65L106 92L128 88L161 107L208 118L259 122L367 85L390 88L441 65L480 86V128H0Z" />
    <path fill={ink} d="M0 76L69 87L80 93L113 97L153 114L195 121L146 126L0 130ZM480 76L405 91L369 110L322 123L480 133Z" />
    {Array.from({ length: 70 }, (_, i) => <path d={`M${(i * 107) % 480 - 24} ${125 + (i * 13) % 49}q15 -2 ${18 + (i % 7) * 7} 0`}
      stroke={ink} stroke-width={i % 3 ? ".8" : "1.6"} fill="none" />)}
    {[0, 1, 2, 3, 4].map(i => <path d="M0 0Q6 -3 9 2Q12 -4 20 -4Q13 -2 9 5Z" fill={ink}
      transform={`translate(${133 + i * 17} ${39 + i * 6 - (i % 3) * 10}) scale(${1 - i * .1})`} />)}
    {lighthouse ? <g fill={ink}>
      <path d="M186 133L211 124L238 121L246 110L290 104L319 126L372 136L283 132Z" />
      <path d="M251 116L258 49H280L287 116Z" fill={paper} stroke={ink} stroke-width="2" />
      <path d="M269 49H280L287 116H272Z" fill={`url(#${hatch})`} />
      <path d="M256 61L282 69L283 82L255 73ZM254 88L285 96L286 106L253 99ZM252 44H286L281 52H256ZM254 32L268 22V15H270V22L284 32Z" />
      <path d="M260 32H278V44H260Z" stroke={ink} stroke-width="2" fill="var(--accent)" />
      <path d="M269 33V43M252 44V39H286V44" fill="none" stroke={ink} />
      <path d="M206 121V104L224 96L239 104V121Z" />
      <path d="M222 108h4v6h-4Z" fill={paper} />
    </g> : plate === "Passage" ? <g fill={ink}>
      <path d="M177 120Q230 128 298 115L279 134H200ZM221 119L235 23V118ZM239 35Q261 75 304 103Q274 99 239 114Z" />
      <path d="M228 45L219 114Q196 109 170 114Q204 85 228 45" fill={paper} stroke={ink} stroke-width="2" />
      <path d="M235 23L206 28L235 32Z" fill="var(--accent)" />
    </g> : <g fill={ink} stroke={ink}>
      <path d="M204 121H276L263 136H217ZM222 112L236 48H244L258 112Z" fill={paper} stroke-width="4" />
      <path d="M216 110H264V122H216ZM238 51V27H242V51ZM225 49H255V55H225ZM227 95Q234 88 234 77Q240 65 246 77Q246 88 253 95Z" />
      <circle cx="240" cy="33" r="6" fill="var(--accent)" />
    </g>}
  </svg>;
}
function preferences() {
  const q = new URLSearchParams(location.hash.split("?")[1]);
  const voice = q.get("voice"), ink = q.get("ink"), slot = q.get("slot");
  return {
    voice: (voice && Object.hasOwn(VOICES, voice) ? voice : "parchment") as Voice,
    mode: (q.get("mode") === "dark" ? "dark" : "light") as Mode,
    ink: (ink === "vivid" || ink === "off" ? ink : "subtle") as Ink,
    slot: (slot && Object.hasOwn(slots, slot) ? slot : "") as HostSlot | "",
  };
}

const details: Record<string, [string, string]> = {
  pilot: ["Iona Reed", "The only pilot who can hear the difference between the east buoy and its twin in fog. She learned the passage in a borrowed skiff."],
  keeper: ["Orin Vale", "Keeper of Northlight for eighteen winters. The glass in the lantern room bears his maker’s mark."],
  dawn: ["The pilot signs on", "At dawn, Iona took the watch and the captain handed over the brass key. The pilot is now responsible for the north passage."],
  dusk: ["The keeper pays the crew", "Orin released six crowns from the station purse. Two shares of three crowns were paid before the bell."],
};
const filters = ["", ...Object.keys(slots)] as (HostSlot | "")[];

export function ShowcaseApp({ children, forgePath = "#/workshop", section = "Showcase", restricted = false }: {
  children?: import("preact").ComponentChildren; forgePath?: string; section?: string; restricted?: boolean;
} = {}) {
  const [{ voice, mode, ink, slot }, set] = useState(preferences);
  const [detail, inspect] = useState("");
  const [receipt, show] = useState<Receipt>();
  const [docs, refresh] = useState(showcaseDocuments);
  const state = useRef(docs);
  const [cursor, page] = useState("");
  const [notice, warn] = useState("");
  const [undoing, pending] = useState(false);
  function change(patch: Partial<ReturnType<typeof preferences>>) {
    const next = { voice, mode, ink, slot, ...patch };
    set(next);
    location.hash = (location.hash.split("?")[0] || "#/showcase")+"?" + new URLSearchParams(next).toString();
    if (patch.slot !== undefined) window.scrollTo(0, 0);
  }
  useEffect(() => {
    const update = () => set(preferences());
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  const host = useMemo<ViewHost>(() => {
    function save(next: ViewSpecDocument[], summary: string): Receipt {
      const previous = state.current;
      state.current = next;
      refresh(next);
      warn("");
      return { summary, async undo() {
        if (state.current !== next) throw Error("A newer change is present.");
        state.current = previous;
        refresh(previous);
      } };
    }
    return {
      async pickEntities(field,q,cursor,signal) {
        signal.throwIfAborted();
        const rows=["pilot","keeper"].map((entityId,i)=>({entityId,displayName:details[entityId][0],kind:"person",
          subtitle:i ? "Northlight keeper" : "Harbor pilot",portraitThumbSha256:i ? "Beacon" : "Passage"}))
          .filter(row=>(!field.entityKinds || field.entityKinds.includes(row.kind)) &&
            (row.displayName+" "+row.subtitle).toLowerCase().includes(q.toLowerCase()));
        const start=cursor ? rows.findIndex(r=>r.entityId===cursor)+1 : 0;
        const items=rows.slice(start,start+25);
        return {items,nextCursor:start+25<rows.length ? items.at(-1)!.entityId : null};
      },
      async moveCard(id,columnId) {
        let summary="";
        const next=state.current.map(d=>({...d,nodes:d.nodes.map(n=>{
          if (n.type!=="BoardView") return n;
          const card=n.columns.flatMap(c=>c.cards).find(c=>c.id===id);
          const dest=n.columns.find(c=>c.id===columnId);
          if (!card || !dest) throw Error("Choose a destination.");
          summary=card.title+" moved to "+dest.label+".";
          return {...n,columns:n.columns.map(c=>{
            const cards=c.cards.filter(v=>v.id!==id);
            if (c===dest) cards.push(card);
            return {...c,cards,count:cards.length};
          })};
        })}));
        if (!summary) throw Error("Missing card.");
        return save(next,summary);
      },
      async preview(action, args, signal) {
        signal.throwIfAborted();
        return planChange(state.current, action, args).summary;
      },
      async commit(action, args) {
        const { next, summary } = planChange(state.current, action, args);
        return { ...save(next, summary), undoLabel: action.verb === "bp.harbor.approve" ? "Undo Batch" : "Undo" };
      },
      showReceipt: show,
      openEntity: inspect,
      openReceipt: inspect,
      page,
      illustration: id => <Engraving plate={id} />,
      moveToken(id, parcelId, x, y) {
        const next = state.current.map(d => d.hostSlot !== "world.atlas.lens" ? d : {
          ...d, nodes: d.nodes.map(n => n.type !== "ParcelMap" ? n : {
            ...n, tokens: n.tokens.map(t => t.id !== id ? t :
              { ...t, parcelId, x, y, anchorZone: n.parcels.find(p => p.id === parcelId)!.anchorZone }),
          }),
        });
        return save(next, "Moved one crew member on the floor plan.");
      },
    };
  }, []);
  const shown = useMemo(() => docs.map(d => {
    if (d.hostSlot !== "gm.desk.panel" || !cursor) return d;
    return { ...d, nodes: d.nodes.map(n => {
      if (n.type !== "LedgerTable") return n;
      const at = n.rows.findIndex(r => r.id === cursor);
      const size = 24;
      return { ...n, rows: n.rows.slice(at, at + size), pagination: {
        total: n.rows.length, previous: n.rows[at - size]?.id, next: n.rows[at + size]?.id,
      } };
    }) };
  }), [docs, cursor]);
  async function undo() {
    if (!receipt || undoing) return;
    pending(true);
    try {
      await receipt.undo();
      show(undefined);
    } catch {
      warn("Couldn’t undo this change. Check the latest entry.");
    } finally {
      pending(false);
    }
  }
  const palette = PALETTES[voice][mode];
  return <div class="studio" data-voice={voice} data-mode={mode}>
    <header><div class="bar wrap">
      <div class="brand"><Compass /><span>RPE Studio</span></div>
      <span class="edition">{section}</span>
      <label><span>World voice</span><select aria-label="World Surface Voice" value={voice} onChange={e => change({ voice: e.currentTarget.value as Voice })}>
        {Object.entries(VOICES).map(([id, name]) => <option value={id}>{name}</option>)}
      </select></label>
      <button class="mode" aria-label="Light or dark mode" aria-pressed={mode === "dark"}
        onClick={() => change({ mode: mode === "dark" ? "light" : "dark" })}>{mode === "dark" ? "☾ Dark" : "☼ Light"}</button>
      <label><span>Speaker ink</span><select aria-label="Speaker Ink" value={ink} onChange={e => change({ ink: e.currentTarget.value as Ink })}>
        <option value="off">Off</option><option value="subtle">Subtle</option><option value="vivid">Vivid</option>
      </select></label>
    </div></header>
      <nav class="studio-nav wrap" aria-label="Studio">
        {(restricted ? [["Showcase","#/showcase"]] : [["Showcase","#/showcase"],["Blueprint Forge",forgePath],["Upgrade","#/system/upgrade"]])
          .map(([title,path])=><a href={path+"?"+new URLSearchParams({voice,mode,ink})}
            aria-current={section===title ? "page" : undefined}>{title}</a>)}
      </nav>
    {children ?? <main class="wrap">
      <nav class="filters" aria-label="Filter the showcase">
        {filters.map(id => <button aria-pressed={slot === id} onClick={() => change({ slot: id })}>
          {id ? slots[id][0] : "All views"}
        </button>)}
      </nav>
      {(!slot || slot === "play.pov.folio") && <section class="scene">
        <div>
          <small class="eyebrow">The Lantern Strait · 3 Frostfall</small>
          <h1>The seventh wave</h1>
          <blockquote style={resolveDialogueStyle(speaker.voice_color_hex, palette["--bg-canvas"], ink)}>
            <p>“{speaker.line}”</p><cite>{speaker.name} · Harbor pilot</cite>
          </blockquote>
        </div>
        <Engraving plate="Beacon" />
      </section>}
      {shown.filter(d => !slot || d.hostSlot === slot).map(d => <section key={d.hostSlot} class="chapter">
        <div class="section-title">
          <small class="eyebrow">{slots[d.hostSlot][0]}</small>
          <h2>{slots[d.hostSlot][1]}</h2>
          {d.hostSlot === "gm.desk.panel" && <button onClick={() => page(cursor ? "" : "book-0")}>{cursor ? "Show all" : "Browse by page"}</button>}
        </div>
        <ViewSpecRenderer document={d} host={host} />
      </section>)}
    </main>}
    {receipt && <aside class="receipt row" aria-live="polite">
      <div><strong>Change Receipt</strong><p>{receipt.summary}</p>{notice && <p role="alert">{notice}</p>}</div>
      <button onClick={undo} disabled={undoing}>{receipt.undoLabel ?? "Undo"}</button>
      <button aria-label="Dismiss receipt" class="ghost" onClick={() => show(undefined)}>×</button>
    </aside>}
    {detail && <Dialog title={details[detail][0]} close={() => inspect("")}><p>{details[detail][1]}</p></Dialog>}
  </div>;
}
