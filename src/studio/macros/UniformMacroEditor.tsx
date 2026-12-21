// UX ch. 8, API §§1.4, 8–9 and CORE §4. Only the server resolves values,
// filters symbols and grades diagnostics. Offsets address the exact source sent.
import { useEffect, useId, useRef, useState } from "preact/hooks";
import type { CacheZoneRank, MacroAudience, MacroDiagnostic, MacroResult, OutputEncoding, Span } from "../../macros";
import { CharacterPicker, WithReader, enc, home, query, worldPath, type Person, type Reader, type StudioScope } from "../wiki/reader";
import { explain, words } from "../workshop/http";
import { ReadStatus, useAction, useRead } from "../workshop/state";
import "./macros.css";

export interface UniformMacroEditorProps extends StudioScope {
  surface?: OutputEncoding;
  template?: string;
  cacheZone?: CacheZoneRank;
  asOfTurnSeq?: number;
  asOfStateSeq?: number;
  migratedBook?: boolean;
  metadata?: Partial<Record<"title" | "publicTitle" | "slug" | "humanHandle", string | null>>;
  fixedZone?: boolean;
  realityId?: string;
  onValidity?(valid: boolean): void;
  onChange?(template: string): void;
  onCacheZoneChange?(zone: CacheZoneRank): void;
  onInsert?(literal: string): void;
}
type Results = { results: (MacroResult & { audience: MacroAudience })[] };
type Suggestions = { groups: { group: string; symbols: string[] }[] };
const families = ["Characters & Aliases", "Scene & World Clock", "Blueprint Values", "Conditionals & Helpers", "Legacy Outlets"];
const ranks = ["Static", "Session stable", "Scene stable", "Volatile"];
const cleanSymbol = (s: string) => words(s.replace(/^known_name/, "Known name").replace("hidden_from", "hidden from"), "Linked value");

// Decode only the evaluator’s encoding, once, at the text-node boundary.
const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", "#91": "[", "#93": "]" };
export function previewText(text: string, surface: OutputEncoding = "plain_text") {
  const pattern = surface === "markdown_prose" ? /&(amp|lt|gt|#91|#93);/g :
    surface === "viewspec_label" ? /&(amp|lt|gt|quot|#39);/g : /&(amp|lt|gt);/g;
  return text.replace(pattern, (_, key: string) => entities[key]);
}

export function UniformMacroEditor(p: UniformMacroEditorProps) {
  return <WithReader scope={p}>{reader => <MacroField {...p} reader={reader} />}</WithReader>;
}

export function MacroField(p: UniformMacroEditorProps & { reader: Reader }) {
  const { reader, surface = "markdown_prose" } = p;
  const [people, setPeople] = useState<readonly Person[]>([]);
  const [source, write] = useState(p.template ?? "");
  const [zone, setZone] = useState<CacheZoneRank>(p.cacheZone ?? 2);
  const [audience, select] = useState<MacroAudience>(reader.open ? "omniscient" : "spoiler_safe");
  const [preview, view] = useState(false);
  const [caret, suggest] = useState<number>();
  const [cursor, move] = useState(0);
  const [chip, inspect] = useState<number>();
  const [job, stage] = useState<string>();
  const editor = useRef<HTMLTextAreaElement>(null);
  const popover = useId();
  const path = worldPath(p) + "/macros";
  const context = { branchId: p.branchId, surface, asOfTurnSeq: p.asOfTurnSeq, asOfStateSeq: p.asOfStateSeq, realityId: p.realityId };
  const legacy = p.migratedBook === true;
  useEffect(() => {
    if (p.template != null && p.template !== source) { write(p.template); inspect(undefined); suggest(undefined); }
  }, [p.template]);
  useEffect(() => { if (p.cacheZone != null) setZone(p.cacheZone); }, [p.cacheZone]);
  const character = audience.startsWith("character:") ? audience.slice(10) : undefined;
  const lens = reader.lens(audience === "omniscient", character);
  const evaluation = useRead(async signal => {
    if (!source) return;
    const reply = await lens.post<Results>(path + "/evaluate",
      { ...context, allowLegacyOutlets:legacy, template: source, cacheZone: zone, audiences: [audience] }, signal);
    const match = reply.results.find(r => r.audience === audience);
    if (!match) throw Error("No matching audience");
    return match;
  }, [reader, source, zone, audience, surface, p.asOfTurnSeq, p.asOfStateSeq, p.realityId, legacy], 180);
  const result = evaluation.data;
  // Use the same evaluator-local SHA-256 index as the body. A second,
  // diagnostic-only projection keeps metadata out of the resolved prose.
  const metadata = p.metadata;
  const twins = useRead(async signal => {
    if (!metadata || !reader.open) return;
    // Give each name its own text node for accurate warning ranges. The
    // evaluator reports the first occurrence of each digest, so scan names first.
    let template = "";
    const fields = (["title","publicTitle","slug","humanHandle"] as const).flatMap(key => {
      const text = metadata[key];
      if (!text) return [];
      const start = template.length;
      template += text;
      const end = template.length;
      template += "{{//}}";
      return [{ key, start, end }];
    });
    if (!fields.length) return;
    const hits = await reader.lens(true).post<Results>(path + "/evaluate",
      { ...context, template:template + source, allowLegacyOutlets:legacy, audiences:["omniscient"] },signal);
    const warnings = hits.results[0].diagnostics.filter(d => d.code === "WARN_SECRET_TWIN_UNMARKED");
    const matches = fields.filter(f => warnings.some(w => w.start < f.end && w.end > f.start));
    return fields.filter(f => matches.some(m => metadata[m.key] === metadata[f.key]));
  },[reader,source,surface,p.asOfTurnSeq,p.asOfStateSeq,p.realityId,legacy,metadata?.title,metadata?.publicTitle,
    metadata?.slug,metadata?.humanHandle],320);
  const token = chip == null ? undefined : result?.sourceChips[chip];
  const resolved = useRead(async signal => {
    if (!token) return;
    const response = await lens.post<Results>(path + "/evaluate",{ ...context, allowLegacyOutlets:legacy,
      template:source.slice(token.start,token.end), cacheZone:zone, audiences:[audience] },signal);
    const visible = response.results.find(r => r.audience === audience);
    if (!visible || visible.diagnostics.some(d => d.severity === "error")) return "";
    return previewText(visible.resolvedText,surface);
  },[reader,token,audience,zone,surface,legacy],120);
  const prefix = caret == null ? undefined : /(?:^|[^\\])\{\{([^{}\n]{0,128})$/.exec(source.slice(0, caret))?.[1];
  const symbols = useRead(async signal => {
    if (prefix == null) return;
    const { groups } = await lens.get<Suggestions>(path + "/autocomplete" + query({ ...context, prefix, allowLegacyOutlets:legacy ? "true" : undefined }), signal);
    return families.filter(group => legacy || group !== "Legacy Outlets").flatMap(group => groups.find(g => g.group === group)?.symbols.map(symbol => ({ group, symbol })) ?? []);
  }, [reader, prefix, audience, surface, p.asOfTurnSeq, p.asOfStateSeq, p.realityId, legacy], 100);
  const choices = (symbols.data ?? []).filter(c => c.group !== "Legacy Outlets");
  const outlets = symbols.data?.filter(c => c.group === "Legacy Outlets") ?? [];
  const promotion = useAction();
  function change(value: string) {
    write(value); p.onChange?.(value); inspect(undefined); stage(undefined);
  }
  function locate(range: Span) {
    view(false); suggest(undefined);
    requestAnimationFrame(() => {
      editor.current?.focus();
      editor.current?.setSelectionRange(range.start, range.end);
    });
  }
  function insert(symbol: string) {
    if (caret == null || prefix == null) return;
    const end = source.slice(caret).startsWith("}}") ? caret + 2 : caret;
    const before = source.slice(0, caret - prefix.length) + symbol + "}}";
    const after = symbol.startsWith("#secret ") ? "{{/secret}}" : symbol.startsWith("#if ") ? "{{/if}}" : "";
    change(before + after + source.slice(end));
    locate({ start: before.length, end: before.length });
  }
  function setRank(next: CacheZoneRank) {
    setZone(next); p.onCacheZoneChange?.(next);
  }
  function diagnostic(d: MacroDiagnostic) {
    const red = d.color === "red";
    return <div class="macro-diagnostic row" data-tone={red ? "neg" : "warn"} role={red ? "alert" : "status"}>
      <strong>{d.code === "WARN_SECRET_TWIN_UNMARKED" && "SHA-256 secret twin · "}
        {d.code === "ERR_MACRO_MUTATION_FORBIDDEN" && "The {{setvar}} command cannot change a story here. "}
        {d.code === "ERR_SECRET_MARK_UNCLOSED" ? "Unclosed secret block — stripped safely until fixed" :
          d.code === "WARN_MACRO_CACHE_ZONE_BREACH" ? "Moving a volatile expression to Scene or Current Turn preserves prompt caching." :
          words(d.message, "Review this template value.")}</strong>
      <button type="button" onClick={() => locate(d)}>Jump to token</button>
      {!p.fixedZone && d.code === "WARN_MACRO_CACHE_ZONE_BREACH" && result && zone < result.cacheZoneRank &&
        <button type="button" onClick={() => setRank(result.cacheZoneRank)}>Move · Zone {result.cacheZoneRank}</button>}
      {d.code === "ERR_MACRO_MUTATION_FORBIDDEN" && reader.open && d.promotion &&
        <button type="button" disabled={promotion.busy || !!job} onClick={() => void promotion.run(async () => {
          // Preserve enclosing secret marks through Stage 1. Do not extract the value in the browser.
          const staged = await reader.lens(true).post<{ jobId: string }>(worldPath(p) + "/import/jobs", {
            branchId: p.branchId, sources: [{ kind: "novels", authority: "rules_mechanics", content: source }],
          });
          stage(staged.jobId);
        })}>Convert to Blueprint/Scene field</button>}
    </div>;
  }
  function sourceLink(ref: string) {
    if (ref.startsWith("wiki:")) return { label: "Wiki article", route: "/world/wiki/" + enc(ref.slice(5)) };
    if (ref.startsWith("bp.")) return { label: "Blueprint", route: "/workshop/blueprints/" + enc(ref.split(".")[1]) };
    return { label: "Character", route: "/world/cast/" + enc(ref) };
  }
  const literal = result && previewText(result.resolvedText, surface);
  const blocked = result?.diagnostics.some(d => d.severity === "error");
  useEffect(() => p.onValidity?.(!!result && !blocked), [result, blocked, p.onValidity]);
  const mirror = useRef<HTMLPreElement>(null);
  const names = new Map<string, string>();
  for (const person of people) {
    names.set(person.entityId, person.canonicalName);
    if (person.humanHandle) names.set(person.humanHandle, person.canonicalName);
  }
  function castNames(ids: string) {
    return ids.split(",").map(id => words(names.get(id.trim()) ?? "", "Selected character")).join(", ");
  }
  const locks = [...source.matchAll(/(?<!\\)\{\{#secret\b([^{}]*)\}\}/g)];
  const active = (target: MacroAudience) => { select(target); suggest(undefined); inspect(undefined); view(true); };
  return <section class="macro-field stack" aria-label="Macro editor">
    <div class="row macro-preview">
      <button type="button" aria-pressed={!preview} onClick={() => view(false)}>Edit Template</button>
      <button type="button" aria-pressed={preview} onClick={() => { view(true); suggest(undefined); }}>Test Preview</button>
      <span>Preview as</span>
      {reader.open && <button type="button" aria-pressed={audience === "omniscient"} onClick={() => active("omniscient")}>Showrunner</button>}
      <button type="button" aria-pressed={audience === "spoiler_safe"} onClick={() => active("spoiler_safe")}>Spoiler-Safe</button>
      {reader.open && <CharacterPicker label="Character" reader={reader} scope={p} selected={character} onPeople={setPeople}
        choose={id => active(("character:" + id) as MacroAudience)} />}
    </div>
    <div class="row">
      <label>Cache zone <select disabled={p.fixedZone} value={zone} onChange={e => setRank(Number(e.currentTarget.value) as CacheZoneRank)}>
        {ranks.map((label, i) => <option value={i}>Zone {i} · {label}</option>)}
      </select></label>
      {result && <span class="pill" data-tone={result.cacheZoneRank > zone ? "warn" : "info"}>
        @cacheZone · Zone {result.cacheZoneRank} · {ranks[result.cacheZoneRank]}</span>}
    </div>
    {!preview && <div class="macro-input stack">
      <label class="stack">Template · Type two opening braces for suggestions
        <span class="macro-sheet">
        <pre ref={mirror} aria-hidden="true">{source.split(/(\{\{[^{}]*\}\})/g).map((value, i) =>
          i % 2 ? <mark data-text={value} /> : <span data-text={value} />)}{"\n"}</pre>
        <textarea ref={editor} onScroll={e => { if (mirror.current) mirror.current.scrollTop = e.currentTarget.scrollTop; }} rows={7} value={source} spellcheck={false} disabled={promotion.busy}
          aria-autocomplete="list" aria-controls={prefix != null ? popover : undefined}
          aria-activedescendant={choices[cursor] ? popover + cursor : undefined}
          onInput={e => { change(e.currentTarget.value); suggest(e.currentTarget.selectionStart); move(0); }}
          onClick={e => { suggest(e.currentTarget.selectionStart); move(0); }}
          onBlur={() => suggest(undefined)}
          onKeyDown={e => {
            if (prefix == null || e.isComposing) return;
            if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); suggest(undefined); }
            else if (choices.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
              e.preventDefault();
              const next = (cursor + (e.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length;
              move(next); document.getElementById(popover + next)?.scrollIntoView({ block: "nearest" });
            } else if (e.key === "Enter" && choices[cursor]) {
              e.preventDefault(); insert(choices[cursor].symbol);
            } else if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) suggest(undefined);
          }} />
        </span>
      </label>
      {prefix != null && <div class="macro-choices" id={popover} role="listbox" aria-label="Template suggestions"
        onMouseDown={e => e.preventDefault()}>
        {!symbols.data ? <ReadStatus {...symbols} label="Suggestions" /> :
          !choices.length && !outlets.length ? <p>No matching symbols here.</p> : choices.map(({ group, symbol }, i) => <>
            {group !== choices[i - 1]?.group && <h4>{group}</h4>}
            <button role="option" type="button" tabIndex={-1} id={popover + i} aria-selected={i === cursor}
              onClick={() => insert(symbol)}>{cleanSymbol(symbol)}</button>
          </>)}
        {legacy && outlets.length > 0 && <div class="stack"><h4>Legacy Outlets · Read-only</h4>
          {outlets.map(c => <span>{cleanSymbol(c.symbol)}</span>)}</div>}
      </div>}
      {locks.map(mark => <div class="secret-frame">
        <button type="button" class="pill" onClick={() => locate({ start: mark.index, end: mark.index + mark[0].length })}>
          🔒 Secret · {Array.from(mark[1].matchAll(/(known|hidden_from)\s*=\s*["']([^"']*)["']/g),
            m => (m[1] === "known" ? "Known by " : "Hidden from ") + castNames(m[2])).join(" · ") || "Check audience"}</button>
      </div>)}
    </div>}
    {source && !result && <ReadStatus {...evaluation} label="Preview" />}
    {result?.diagnostics.map(diagnostic)}
    {twins.error && <ReadStatus {...twins} label="Secret twin check" />}
    {twins.data?.map(f => <div role="status" class="macro-diagnostic" data-tone="warn">
      SHA-256 secret twin · {({title:"Title",publicTitle:"Public title",slug:"Article link",humanHandle:"Handle"})[f.key]} repeats a secret. Choose a safe public name.
    </div>)}
    {promotion.error && <p role="alert">{explain(promotion.error)}</p>}
    {job && <button type="button" onClick={() => p.onNavigate(home(p) + "/workshop/import/" + enc(job))}>Review field on Drafting Table</button>}
    {preview && result && !blocked && <div class="stack macro-output">
      <p>{words(literal ?? "", "No visible text for this audience.")}</p>
      {result.redactedSpans.filter(s => s.redacted).map(s =>
        <button type="button" class="pill" data-tone="warn" onClick={() => locate(s)}>Hidden in this preview</button>)}
      {p.onInsert && <button type="button" class="primary" disabled={!result.resolvedText} onClick={() =>
        p.onInsert!(literal!)}>Insert into draft</button>}
    </div>}
    {result && !blocked && <div class="row">
      {result.sourceChips.map((item, i) => {
        const link = sourceLink(item.sourceRef);
        return <div class="source-chip">
          <button type="button" aria-expanded={chip === i} onMouseEnter={() => inspect(i)} onFocus={() => inspect(i)}
            onClick={() => inspect(i)} onKeyDown={e => { if (e.key === "Escape") inspect(undefined); }}>
            {cleanSymbol(source.slice(item.start, item.end))}</button>
          {chip === i && <div class="row" role="status">
            <strong>Resolved Preview · {link.label}</strong>
            {resolved.error ? <ReadStatus {...resolved} label="Token" /> :
              <span>{resolved.data == null ? "Checking…" : words(resolved.data,"Hidden for this audience")}</span>}
            {(reader.open || link.label === "Wiki article") &&
              <button type="button" onClick={() => p.onNavigate(home(p) + link.route)}>Open source</button>}
            <button type="button" onClick={() => locate(item)}>Show token</button>
            <button type="button" onClick={() => inspect(undefined)}>Close preview</button>
          </div>}
        </div>;
      })}
    </div>}
  </section>;
}
