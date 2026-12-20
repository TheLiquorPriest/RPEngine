// UX §§3.4, 4, 7.4, 8 and API §§2, 6–8. Every projection, including
// historical comparisons and bound panels, belongs to one authenticated lens.
import { useState } from "preact/hooks";
import type { CanonActivationRule, KeysetPageReply } from "../../kernel/types";
import { ViewSpecRenderer, type ViewHost } from "../components";
import type { BoundView, ChangeReceipt, VerbPreview } from "../workshop/client";
import { explain, words } from "../workshop/http";
import { PageButtons, ReadStatus, useAction, usePages, useRead } from "../workshop/state";
import { MacroField, previewText } from "../macros/UniformMacroEditor";
import { WikiActivationSimulator, ActivationControls, type Collection } from "./WikiActivationSimulator";
import { WikiGovernance } from "./WikiGovernance";
import { WithReader, ReceiptInspector, CharacterPicker, branchPath, enc, home, query, type Reader, type Person, type Lens, type StudioScope } from "./reader";
import "./wiki.css";

type Link = { slug: string; title: string };
interface Article extends Link {
  entityId?: string; asOfTurnSeq: number; markdown: string; markdownTemplate?: string;
  collectionId?: string; activationRule?: CanonActivationRule;
  backlinks: (Link & { sectionAnchor: string })[]; timeline: { turnSeq: number; summary: string }[];
  protectedUnknowns?: { lockId: string; status: string; subject: string }[];
  compare?: Pick<Article, "title" | "asOfTurnSeq" | "markdown"> | null;
}
interface Context {
  base: string; scope: StudioScope; reader: Reader; lens: Lens; head: number;
  titles: ReadonlyMap<string, string>;
  open(slug: string): void; refresh(slug?: string): void;
}
const turn = (n: number) => "Turn #" + n.toLocaleString("en-US");
function Prose({ text, ctx }: { text: string; ctx: Context }) {
  return <div class="wiki-prose">{previewText(text).split(/\r?\n/).filter(Boolean).map(line => {
    const Tag = /^#{1,6} /.test(line) ? "h3" : line.startsWith("> ") ? "blockquote" : "p";
    return <Tag>{line.replace(/^(#{1,6}|>) /, "").split(/(\[\[[^\]]+\]\]|\*\*[^*]+\*\*)/g).map(part => {
      if (!part) return null;
      if (part.startsWith("**")) return <strong>{words(part.slice(2, -2), "Reference")}</strong>;
      if (!part.startsWith("[[")) return part.trim() ? words(part, "Restricted passage") : part;
      const [path, label] = part.slice(2, -2).split("|");
      const slug = path.split("#")[0].trim();
      return <button class="wiki-ref" onClick={() => ctx.open(slug)}>
        {words(label ?? ctx.titles.get(slug) ?? slug.replaceAll("-", " "), "Linked article")}</button>;
    })}</Tag>;
  })}</div>;
}

function Infobox({ base, scope, lens, head, entityId, at, realityId, refresh }: Context & {
  entityId: string; at: number; realityId: string;
}) {
  const pages = usePages();
  const read = useRead(signal => lens.get<KeysetPageReply<BoundView>>(base + "/viewspecs/wiki.entity.infobox" +
    query({ entityId, realityId, asOfTurnSeq: at, cursor: pages.cursor }), signal), [base, entityId, realityId, at, pages.cursor]);
  const [receipt, inspect] = useState<string>();
  const [position, show] = useState<string>();
  function host(bp: string): ViewHost {
    const verb = (name: string) => base + "/blueprints/" + enc(bp) + "/verbs/" + enc(name) + "/invoke";
    return {
      async preview(action, args, signal) {
        const result = await lens.post<VerbPreview>(verb(action.verb), { audience: action.audience, args,
          expectedHeadSeq: at, dryRun: true }, signal);
        return words(result.wordedPreview, "Check this change in Blueprints.");
      },
      async commit(action, args) {
        if (at !== head) throw Error("Return to the current turn before making changes.");
        const result = await lens.post<ChangeReceipt>(verb(action.verb), {
          audience: action.audience, args, expectedHeadSeq: at, dryRun: false,
        });
        return { summary: words(result.wordedSummary, "Change saved"), undo: async () => {
          await lens.post(base + "/receipts/" + enc(result.receiptId) + "/undo",
            { expectedHeadSeq: result.headSeq, realityId: result.realityId });
          refresh();
        } };
      },
      openEntity: id => scope.onNavigate(home(scope) + "/stage/cast/" + enc(id)),
      openReceipt: inspect,
      illustration: id => <img alt="Article illustration" src={"/api/v1" + base + "/media/" + enc(id) + "?thumbnail=true"} />,
      page: pages.move, moveToken: (_token, _parcel, x, y) => show("Preview position · " + x + " × " + y),
    };
  }
  if (!read.data) return <ReadStatus {...read} label="Article panels" />;
  if (!read.data.items.length && !pages.previous) return null;
  return <aside class="wiki-rail wiki-card stack">
    {read.data.items.map(v => <ViewSpecRenderer key={v.blueprintId} document={v.viewSpec} host={host(v.blueprintId)}
      scope={{ hostSlot: "wiki.entity.infobox", audiences: lens.full ?
        ["pov_actor", "gm_steward", "author_horizon", "workshop_architect"] : ["pov_actor"] }} />)}
    {receipt && <ReceiptInspector id={receipt} base={base} lens={lens} close={() => inspect(undefined)} />}
    {position && <p role="status">{position}</p>}
    <PageButtons {...pages} next={read.data.nextCursor} />
  </aside>;
}

function Templates({ base, lens, head, refresh }: Context) {
  const pages = usePages(), subjects = usePages();
  const list = useRead(signal => lens.get<{ templateId: string; title: string; articles: unknown[] }[]>(
    base + "/wiki/templates" + query({ cursor: pages.cursor, limit: 50 }), signal), [pages.cursor]);
  const choices = useRead(signal => lens.get<KeysetPageReply<Person>>(base + "/entities" +
    query({ limit: 100, cursor: subjects.cursor }), signal), [subjects.cursor]);
  const action = useAction();
  if (!list.data) return <ReadStatus {...list} label="Templates" />;
  if (!choices.data) return <ReadStatus {...choices} label="Subjects" />;
  return <section class="wiki-card stack">
    <h3>Reusable Wiki Dossier Templates</h3>
    <form class="stack" onSubmit={e => {
      if (!(e as SubmitEvent).submitter?.hasAttribute("data-save")) { e.preventDefault(); return; }
      e.preventDefault();
      const data = new FormData(e.currentTarget);
      void action.run(async () => {
        const prefix = String(data.get("handle")).trim();
        const created = await lens.post<{ articles: Link[] }>(base + "/wiki/templates/" + enc(String(data.get("template"))) +
          "/instantiate", { title: data.get("title"), entityId: data.get("entity"), handlePrefix: prefix,
          slugPrefix: prefix, expectedHeadSeq: head });
        refresh(created.articles[0].slug);
      });
    }}>
      <label>Template <select name="template" required>
        {list.data.map(t => <option value={t.templateId}>{words(t.title, "Dossier")} · {t.articles.length} sections</option>)}
      </select></label>
      <PageButtons {...pages} next={list.data.length === 50 ? list.data.at(-1)!.templateId : null} />
      <label>Subject <select name="entity" required>{choices.data.items.map(e =>
        <option value={e.entityId}>{words(e.canonicalName, "World record")}</option>)}</select></label>
      {!choices.data.items.length && <p>Choose a world with an existing subject first.</p>}
      <PageButtons {...subjects} next={choices.data.nextCursor} />
      <label>Title <input required name="title" /></label>
      <label>Short handle <input name="handle" required pattern={"[a-zA-Z0-9.\\-]+"} placeholder="harbor" /></label>
      <button data-save class="primary" disabled={action.busy || !choices.data.items.length || !list.data.length}>Create Dossier</button>
    </form>
    {action.error && <p role="alert">{explain(action.error)}</p>}
  </section>;
}

function EditArticle({ ctx, article }: { ctx: Context; article?: Article }) {
  const [source, change] = useState(article?.markdownTemplate ?? "");
  const [rule, save] = useState(article?.activationRule);
  const [collection, group] = useState(article?.collectionId ?? "");
  const [valid, validate] = useState(false);
  const { lens, base, scope, reader, head, refresh } = ctx;
  const collections = useRead(signal => lens.get<Collection[]>(base + "/wiki/collections?limit=200", signal), [base]);
  const action = useAction();
  return <form class="stack wiki-card" onSubmit={e => {
      if (!(e as SubmitEvent).submitter?.hasAttribute("data-save")) { e.preventDefault(); return; }
    e.preventDefault();
    if (!valid || !source || !collections.data) return;
    const fields = new FormData(e.currentTarget);
    const slug = article?.slug ?? String(fields.get("slug"));
    void action.run(async () => {
      await lens.post(base + "/wiki/articles" + (article ? "/" + enc(slug) : ""), {
        slug: article ? undefined : slug, title: fields.get("title"), markdownTemplate: source, activationRule: rule,
        collectionId: collection || undefined, expectedHeadSeq: head,
      }, undefined, article ? "PATCH" : "POST");
      refresh(slug);
    });
  }}>
    <label>Title <input required name="title" defaultValue={article?.title} /></label>
    {!article && <label>Short handle <input required name="slug" pattern={"[a-zA-Z0-9.\\-]+"} /></label>}
    {collections.data ? <label>Collection <select name="collection" value={collection} onChange={e => group(e.currentTarget.value)}>
      {!article?.collectionId && <option value="">Independent article</option>}
      {collections.data.map(c => <option value={c.collectionId}>{words(c.title, "Collection")}</option>)}
    </select></label> : <ReadStatus {...collections} label="Collections" />}
    <MacroField {...scope} reader={reader} template={source} onChange={value => { validate(false); change(value); }} onValidity={validate} />
    <details><summary>Activation rules</summary>
      <ActivationControls base={base} lens={lens} rule={rule} save={next => save(rule ? next : { ...next, audienceLayers: ["gm"] })} />
    </details>
    {action.error && <p role="alert">{explain(action.error)}</p>}
    <button data-save class="primary" disabled={!valid || !source || action.busy || !collections.data ||
      rule?.mode === "graph_bound" && !rule.boundEntityIds?.length}>Save Article</button>
  </form>;
}

function Reading({ ctx, slug, at, compare, realityId, lensQuery }: {
  ctx: Context; slug: string; at: number; compare?: number; realityId: string;
  lensQuery: { lens: string; characterSeatId?: string };
}) {
  const { lens, base, open, head, refresh } = ctx;
  const read = useRead(signal => lens.get<Article>(base + "/wiki/articles/" + enc(slug) +
    query({ ...lensQuery, asOfTurnSeq: at, compareTurnSeq: compare, realityId }), signal), [slug, at, compare, realityId]);
  const [edit, editing] = useState(false);
  const action = useAction();
  const a = read.data;
  if (!a) return <ReadStatus {...read} label="Article" />;
  const lock = lens.full && a.protectedUnknowns?.find(l => l.status === "locked");
  const before = a.compare;
  const changed = before?.markdown !== a.markdown || before?.title !== a.title;
  return <div class="stack">
    <div class="row">
      <h2>{words(a.title, "Wiki article")}</h2>
      {lens.full && at === head && <>
        <button aria-pressed={!!lock} disabled={action.busy} onClick={() => void action.run(async () => {
          await lens.post(base + "/protected-unknowns" + (lock ? "/" + enc(lock.lockId) : ""), lock ?
            { status: "released", expectedHeadSeq: head } : { subject: a.title, scopeTags: [a.slug], expectedHeadSeq: head },
            undefined, lock ? "PATCH" : "POST");
          refresh();
        })}>{lock && "🔒 "}Protected Mystery (Do Not Resolve)</button>
        {a.markdownTemplate !== undefined && <button aria-pressed={edit} onClick={() => editing(!edit)}>
          {edit ? "Close Editor" : "Edit Article"}</button>}
      </>}
    </div>
    {action.error && <p role="alert">{explain(action.error)}</p>}
    {edit && lens.full && at === head && <EditArticle ctx={ctx} article={a} />}
    {compare != null && <div class="wiki-card">
      <h3>{turn(before?.asOfTurnSeq ?? compare)} → {turn(at)} · {changed ? "Changed" : "Unchanged"}</h3>
      {changed && <div class="split">
        <section><strong>Before</strong>{before ? <><h4>{words(before.title, "Article")}</h4><Prose text={before.markdown} ctx={ctx} /></> : <p>No earlier article.</p>}</section>
        <section><strong>After</strong><h4>{words(a.title, "Article")}</h4><Prose text={a.markdown} ctx={ctx} /></section>
      </div>}
    </div>}
    <div class="wiki-body">
      {a.entityId && (lens.full || lens.step === a.entityId) &&
        <Infobox {...ctx} at={at} entityId={a.entityId} realityId={realityId} />}
      <article class="stack">
        <Prose text={a.markdown} ctx={ctx} />
        <h3>Mentioned In</h3>
        <div class="row">{a.backlinks.length ? a.backlinks.map(l => <button class="pill" onClick={() => open(l.slug)}>
          {words(l.title, "Backlink")} {words(l.sectionAnchor, "")}</button>) : <small>No backlinks at this turn.</small>}</div>
        {a.timeline.length > 0 && <details><summary>Article timeline</summary>
          {a.timeline.map(m => <p>{turn(m.turnSeq)} · {words(m.summary, "Story event")}</p>)}</details>}
      </article>
    </div>
  </div>;
}

export interface LivingWikiPostureProps extends StudioScope { focusId?: string; subRoute?: string }
function Library({ p, reader, mode }: { p: LivingWikiPostureProps; reader: Reader; mode: string }) {
  const base = branchPath(p);
  const lensQuery = { lens: mode.startsWith("character:") ? "character" : mode,
    characterSeatId: mode.startsWith("character:") ? mode.slice(10) : undefined };
  const lens = reader.lens(mode === "omniscient", lensQuery.characterSeatId);
  const pages = usePages();
  const [slug, select] = useState(p.focusId);
  const [cut, travel] = useState<number>();
  const [compare, versus] = useState<number>();
  const [tab, show] = useState(p.subRoute ?? "read");
  const list = (signal: AbortSignal, cursor?: string, asOfTurnSeq?: number) =>
    lens.get<KeysetPageReply<Link>>(base + "/wiki/articles" + query({ ...lensQuery, cursor, asOfTurnSeq, limit: 50 }), signal);
  const latest = useRead(signal => list(signal), [base]);
  const head = latest.data?.asOfTurnSeq;
  const page = useRead(async signal => head !== undefined && (pages.cursor || cut !== undefined) ?
    list(signal, pages.cursor, cut ?? head) : latest.data, [head, latest.data, pages.cursor, cut], 120);
  if (!latest.data || head == null) return <ReadStatus {...latest} label="Wiki" />;
  const data = !pages.cursor && cut == null ? latest.data : page.data;
  const at = cut ?? head;
  function open(id: string) { select(id); show("read"); }
  function refresh(id?: string) {
    if (id) open(id);
    pages.reset(); travel(undefined); versus(undefined); latest.refresh();
  }
  const ctx = { base, reader, scope: p, lens, head, open, refresh, titles: new Map(data?.items.map(a => [a.slug, a.title])) };
  const current = slug ?? data?.items[0]?.slug;
  const tabs = { read: "Articles", ...(reader.owner && { collections: "Activation Simulator" }),
    ...(lens.full && { create: "New Article", templates: "Dossier Templates", governance: "Canon Proposals" }) };
  const active = Object.hasOwn(tabs, tab) ? tab : "read";
  return <div class="stack">
    <nav class="row">{Object.entries(tabs).map(([key, label]) =>
      <button aria-pressed={active === key} onClick={() => show(key)}>{label}</button>)}</nav>
    {active === "collections" && <WikiActivationSimulator {...ctx} />}
    {active === "templates" && <Templates {...ctx} />}
    {active === "create" && <EditArticle ctx={ctx} />}
    {active === "governance" && <WikiGovernance {...ctx} />}
    {active === "read" && <>
      <div class="row wiki-card">
        <label>As of {turn(at)} <input type="range" value={at} min={0} max={head}
          onInput={e => { pages.reset(); travel(Number(e.currentTarget.value)); }} /></label>
        <button aria-pressed={compare != null} onClick={() =>
          versus(compare == null ? Math.max(0, at - 1) : undefined)}>Compare Turns</button>
        {compare != null && <label>Compare with {turn(compare)} <input type="range" min={0} max={head} value={compare}
          onInput={e => versus(Number(e.currentTarget.value))} /></label>}
        <button onClick={() => refresh()}>Latest turn</button>
      </div>
      {!data ? <ReadStatus {...page} label="Articles" /> : <>
        <div class="row">
          <label>Article <select value={current} onChange={e => open(e.currentTarget.value)}>
            {!data.items.some(a => a.slug === current) && <option value={current}>Linked article</option>}
            {data.items.map(a => <option value={a.slug}>{words(a.title, "Article")}</option>)}
          </select></label><PageButtons {...pages} next={data.nextCursor} />
        </div>
        {current ? <Reading key={current} ctx={ctx} slug={current} at={at} compare={compare}
          realityId={data.realityId} lensQuery={lensQuery} /> : <p>No articles visible at this turn.</p>}
      </>}
    </>}
  </div>;
}
function Lenses({ p, reader }: { p: LivingWikiPostureProps; reader: Reader }) {
  const [mode, choose] = useState(reader.open ? "omniscient" : "spoiler_safe");
  return <section class="living-wiki stack">
    <h2>Living World Wiki</h2>
    <div class="row">
      {reader.open && <button aria-pressed={mode === "omniscient"} onClick={() => choose("omniscient")}>Omniscient Master Bible</button>}
      <button aria-pressed={mode === "spoiler_safe"} onClick={() => choose("spoiler_safe")}>Spoiler-Safe Reader View</button>
      {reader.open && <CharacterPicker reader={reader} scope={p} label="As Known By"
        selected={mode.startsWith("character:") ? mode.slice(10) : undefined} choose={id => choose("character:" + id)} />}
    </div>
    <Library key={JSON.stringify([mode, p.focusId, p.subRoute])} p={p} reader={reader} mode={mode} />
  </section>;
}
export function LivingWikiPosture(p: LivingWikiPostureProps) {
  return <WithReader scope={p}>{reader => <Lenses p={p} reader={reader} />}</WithReader>;
}
