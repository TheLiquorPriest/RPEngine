// UX §§3.4, 4, 6.5, 8 and API §§2, 6–8. Every projection, including
// historical comparisons and bound panels, belongs to one authenticated lens.
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Receipts } from "../shell/ReceiptPortal";
import type { NativeCanonActivation, Tier3SharedBeliefScope, RetconFence, LegacyTriggerFacetReadOnly, KeysetPageReply } from "../../kernel/types";
import { ViewSpecRenderer, type ViewHost } from "../components";
import { parcelScale, panelPath, usePanels, type Panel } from "../stage/StagePanels";
import { useUnsavedChanges } from "../shell/SheetStack";
import { SectionTabs } from "../shell/SectionTabs";
import { useDesktop } from "../play/TurnActions";
import { Activation, BookHeader, Books, enabled, Entries, tiers, useBookActions, views, type Entry, type View } from "./WorldBooks";
import type { ChangeReceipt, VerbPreview } from "../workshop/client";
import { collectionPage, type CollectionPage, explain, words } from "../workshop/http";
import { PageButtons, ReadStatus, useAction, usePages, useRead } from "../workshop/state";
import { MacroField, previewText } from "../macros/UniformMacroEditor";
import { BindingWizard, Continuity, LegacyTriggers } from "./Continuity";
import { WikiActivationSimulator, ActivationControls, Subjects, defaultRule, type Collection } from "./WikiActivationSimulator";
import { WikiGovernance } from "./WikiGovernance";
import { WithReader, ReceiptInspector, CharacterPicker, branchPath, enc, home, query, type Reader, type Person, type Lens, type StudioScope } from "./reader";
import "./wiki.css";

const tierVisibility: Record<keyof typeof tiers, string> = {
  meta_secret: "Active for Showrunner, GM, and Narrator. Hidden from characters and players under the Spoiler Veil.",
  objective_truth: "Active for the Narrator, GM, and players with the Spoiler Veil down. Inline secret blocks stay hidden.",
  shared_belief: "Active for the Narrator, GM, and matching groups, places, or origins.",
};
type Link = Entry & { slug: string; title: string; epistemicTier?:keyof typeof tiers;needsPublicReview?:boolean;collectionId?:string;
  overriddenAtNarrowerScope?:boolean;
  attributions?:{header:string;hops:number;diamondConflict:boolean}[];diamondConflict?:boolean };
interface Article extends Link {
  humanHandle?:string|null; migratedBook?:boolean;
  entityId?: string; asOfTurnSeq: number; markdown: string; markdownTemplate?: string;
  collectionId?: string; nativeActivation?:NativeCanonActivation;publicTitle?:string;publicSlug?:string;tier3Scope?:Tier3SharedBeliefScope;
  retconFence?:RetconFence;legacyTriggerFacet?:LegacyTriggerFacetReadOnly;
  backlinks: (Link & { sectionAnchor: string })[]; timeline: { turnSeq: number; summary: string }[];
  protectedUnknowns?: { lockId: string; status: string; subject: string }[];
  compare?: Pick<Article, "title" | "asOfTurnSeq" | "markdown"> | null;
}
interface Context {
  base: string; scope: LivingWikiPostureProps; reader: Reader; lens: Lens; head: number;latest:number;
  collectionId?:string;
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

function Infobox({ base, scope, lens, head,latest, entityId, at, realityId, refresh }: Context & {
  entityId: string; at: number; realityId: string;
}) {
  const pages = usePages();
  const readOnly=!lens.full || !scope.veilOpen || !!scope.readOnly || scope.asOfTurnSeq!=null || at!==latest;
  const read = useRead(signal => lens.get<KeysetPageReply<Panel>>(base + "/viewspecs/wiki.entity.infobox" +
    query({ entityId, realityId, ...(at===latest ? {asOfStateSeq:head} : {asOfTurnSeq:at}), cursor: pages.cursor }), signal), [base, entityId, realityId, at, head, pages.cursor]);
  const panels = usePanels(read.data?.items);
  const showReceipt = useContext(Receipts);
  const [receipt, inspect] = useState<string>();
  function host(view: Panel,bp = view.blueprintId): ViewHost {
    const revision=view.asOfStateSeq ?? read.data!.asOfStateSeq;
    const verb = (name: string) => base + "/blueprints/" + enc(bp) + "/verbs/" + enc(name) + "/invoke";
    return {
      asOfStateSeq:revision, worldId:scope.worldId, branchId:scope.branchId, realityId,
      veil:lens.full ? "open" : "down", seatId:lens.step ?? scope.seatId,
      get:(path,signal)=>lens.get(base+panelPath(path,entityId),signal),
      pickEntities:(field,q,cursor,signal,asOfStateSeq)=>lens.get(base+"/entities/picker"+query({
        kinds:field.entityKinds?.join(","),blueprintTable:field.blueprintTable,q:q || undefined,cursor,limit:25,
        asOfStateSeq:asOfStateSeq ?? revision,realityId,
      }),signal),
      showReceipt,forBlueprint:id=>host(view,id),refresh:()=>refresh(),retryExtension:()=>read.refresh(),
      async preview(action, args, signal) {
        const result = await lens.post<VerbPreview>(verb(action.verb), { audience: action.audience, args,
          expectedHeadSeq: revision, realityId, dryRun: true }, signal);
        return words(result.wordedPreview, "Check this change in Blueprints.");
      },
      async commit(action, args) {
        if (readOnly) throw Error("Return to the current turn before making changes.");
        const result = await lens.post<ChangeReceipt>(verb(action.verb), {
          audience: action.audience, args, expectedHeadSeq: revision, realityId, dryRun: false,
        });
        if (!result.receiptId) throw Error("This change was not confirmed.");
        refresh();
        return { summary: words(result.wordedSummary, "Change saved"), undo: async () => {
          await lens.post(base + "/receipts/" + enc(result.receiptId) + "/undo",
            { expectedHeadSeq: result.headSeq, realityId: result.realityId });
          refresh();
        } };
      },
      openEntity: id => scope.onNavigate(home(scope) + "/world/cast/" + enc(id)),
      openReceipt: inspect,
      illustration: id => <img alt="Article illustration" src={"/api/v1" + base + "/media/" + enc(id) + "?thumbnail=true"} />,
      page: pages.move,
      async moveToken(id,placeId,x,y) {
        if (readOnly) throw Error("Return to the live map to move a token.");
        const scale=parcelScale(view.viewSpec.nodes,id);
        if (!scale) throw Error("No map for this token.");
        const result=await lens.post<ChangeReceipt>(base+"/entities/"+enc(id)+"/pose",{
          expectedHeadSeq:revision,realityId,pose:{placeId,realityId,posM:{x:x*scale,y:y*scale,z:0}},
        },undefined,"PUT");
        if (!result.receiptId) throw Error("This move was not confirmed.");
        refresh();
        return {summary:words(result.wordedSummary,"Token moved"),undo:async()=>{
          await lens.post(base+"/receipts/"+enc(result.receiptId)+"/undo",{expectedHeadSeq:result.headSeq,realityId});
          refresh();
        }};
      },
    };
  }
  if (!read.data) return <ReadStatus {...read} label="Article panels" />;
  if (!read.data.items.length && !pages.previous) return null;
  return <aside class="wiki-rail wiki-card stack">
    {panels.map((v,i) => <ViewSpecRenderer key={v.blueprintId+":"+(v.specId ?? i)} document={v.viewSpec} host={host(v)}
      {...{specId:v.specId, entityId:v.entityId ?? entityId}} blueprintId={v.blueprintId} items={v.items} nextCursor={v.nextCursor}
      extensions={v.extensions} extensionFaults={v.extensionFaults} asOfStateSeq={v.asOfStateSeq ?? read.data!.asOfStateSeq} realityId={realityId}
      scope={{ hostSlot: "wiki.entity.infobox", readOnly, audiences: lens.full ?
        ["pov_actor", "gm_steward", "author_horizon", "workshop_architect"] : ["pov_actor"] }} />)}
    {receipt && <ReceiptInspector id={receipt} base={base} lens={lens} close={() => inspect(undefined)} />}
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
  const [title,setTitle]=useState(article?.title ?? "");
  const [publicTitle,setPublicTitle]=useState(article?.publicTitle ?? "");
  const [slug,setSlug]=useState(article?.slug ?? "");
  const humanHandle=article?.humanHandle;
  const migratedBook=article?.migratedBook ?? (!!article?.legacyTriggerFacet?.readOnlyMigrationFacet && !article.legacyTriggerFacet.retired);
  const [rule, save] = useState<NativeCanonActivation>(article?.nativeActivation ?? defaultRule);
  const [tier,choose]=useState(article?.epistemicTier ?? "objective_truth");
  const [reviewed, setReviewed] = useState(false);
  const visibilityId = useId();
  const [audience,set]=useState<Tier3SharedBeliefScope>(article?.tier3Scope ?? {scopeKind:"everyone"});
  const [revision]=useState(ctx.head);
  const [collection, group] = useState(article ? article.collectionId ?? "" : ctx.collectionId ?? "");
  const [valid, validate] = useState(false);
  const { lens, base, scope, reader, head, refresh } = ctx;
  const books=usePages();
  const collections = useRead(async signal => collectionPage(await lens.get<CollectionPage<Collection>>(
    base + "/wiki/collections"+query({limit:50,cursor:books.cursor}), signal)), [base,books.cursor]);
  const action = useAction();
  const [dirty,mark]=useState(false);
  const form=useRef<HTMLFormElement>(null);
  const disabled=!valid || !source || action.busy || !collections.data || head!==revision;
  useUnsavedChanges(dirty,action.busy,disabled ? undefined : ()=>{
    const button=form.current?.querySelector<HTMLButtonElement>("button[data-save]");
    if (button) form.current?.requestSubmit(button);
  });
  return <form class="stack wiki-card" ref={form} onInput={()=>mark(true)} onSubmit={e => {
      if (!(e as SubmitEvent).submitter?.hasAttribute("data-save")) { e.preventDefault(); return; }
    e.preventDefault();
    if (!valid || !source || !collections.data) return;
    const fields = new FormData(e.currentTarget);
    void action.run(async () => {
      await lens.post(base + "/wiki/articles" + (article ? "/" + enc(slug) : ""), {
        slug: article ? undefined : slug, title: fields.get("title"), markdownTemplate: source, nativeActivation: rule,
        publicTitle:fields.get("publicTitle") || undefined,publicSlug:fields.get("publicSlug") || undefined,
        epistemicTier:tier,tier3Scope:tier==="shared_belief" ? audience : undefined,
        needsPublicReview: article?.needsPublicReview ? !reviewed : undefined,
        collectionId: collection || undefined, expectedHeadSeq: revision,
      }, undefined, article ? "PATCH" : "POST");
      refresh(slug);
    });
  }}>
    <label>Title <input required name="title" value={title} onInput={e=>setTitle(e.currentTarget.value)} /></label>
    <label>Public title<input name="publicTitle" value={publicTitle} onInput={e=>setPublicTitle(e.currentTarget.value)}/></label>
    <label>Public handle<input name="publicSlug" defaultValue={article?.publicSlug}/></label>
    <label>Tier<select value={tier} aria-describedby={visibilityId} onChange={e => {
      const nextTier = e.currentTarget.value as keyof typeof tiers;
      choose(nextTier);
      if (nextTier === "meta_secret") {
        save(prev => ({ ...prev, audienceLayers: ["company", "gm", "narrator"] }));
        if (article?.needsPublicReview) setReviewed(false);
      } else if (nextTier === "objective_truth" || nextTier === "shared_belief") {
        save(prev => tier === "meta_secret" || !prev.audienceLayers.includes("public_cast")
          ? { ...prev, audienceLayers: defaultRule.audienceLayers } : prev);
        if (article?.needsPublicReview) setReviewed(true);
      }
    }}>
      {Object.entries(tiers).map(([k,v])=><option value={k}>{v}</option>)}</select></label>
    <small id={visibilityId}>{tierVisibility[tier]}</small>
    {article?.needsPublicReview && <label><input type="checkbox" name="reviewed" checked={reviewed}
      onChange={e => setReviewed(e.currentTarget.checked)} />Public review complete</label>}
    {tier==="shared_belief" && <fieldset class="stack"><legend>Whose belief?</legend>
      <select aria-label="Source of belief" value={audience.scopeKind} onChange={e=>set({scopeKind:e.currentTarget.value as Tier3SharedBeliefScope["scopeKind"]})}>
        <option value="everyone">Everyone</option><option value="place">Common talk in a place</option>
        <option value="collective">Doctrine of a group</option><option value="origin_lens">Origin</option>
      </select>
      {audience.scopeKind!=="everyone" && <Subjects {...{base,lens}} kinds={audience.scopeKind==="origin_lens" ? undefined : audience.scopeKind}
        selected={audience.collectiveIds ?? audience.placeIds ?? audience.originLensIds ?? []}
        change={ids=>set({...audience,[audience.scopeKind==="place" ? "placeIds" : audience.scopeKind==="collective" ? "collectiveIds" : "originLensIds"]:ids})}/>}
    </fieldset>}
    {!article && <label>Short handle <input required name="slug" value={slug} onInput={e=>setSlug(e.currentTarget.value)} pattern={"[a-zA-Z0-9.\\-]+"} /></label>}
    {collections.data ? <label>Collection <select name="collection" value={collection} onChange={e => group(e.currentTarget.value)}>
      {!article?.collectionId && <option value="">Independent article</option>}
      {collection && !collections.data.items.some(c=>c.collectionId===collection) && <option value={collection}>Selected collection</option>}
      {collections.data.items.map(c => <option value={c.collectionId}>{words(c.title, "Collection")}</option>)}
    </select></label> : <ReadStatus {...collections} label="Collections" />}
    <PageButtons {...books} next={collections.data?.nextCursor ?? null}/>
    <MacroField {...scope} reader={reader} template={source} metadata={{ title, publicTitle, slug, humanHandle }}
      migratedBook={migratedBook} onChange={value => { mark(true);validate(false); change(value); }} onValidity={validate} />
    <details><summary>Activation rules</summary>
      <ActivationControls base={base} lens={lens} rule={rule} save={save} />
    </details>
    {action.error && <p role="alert">{explain(action.error)}</p>}
    <button data-save class="primary" disabled={disabled}>Save Article</button>
  </form>;
}

function Reading({ ctx, slug, at, compare, realityId, lensQuery }: {
  ctx: Context; slug: string; at: number; compare?: number; realityId: string;
  lensQuery: { lens: string; characterSeatId?: string };
}) {
  const { lens, base, open, head, latest, refresh } = ctx;
  const read = useRead(signal => lens.get<Article>(base + "/wiki/articles/" + enc(slug) +
    query({ ...lensQuery, ...(at===latest ? {asOfStateSeq:head} : {asOfTurnSeq:at}), compareTurnSeq: compare, realityId }), signal), [slug, at, compare, realityId,head]);
  const [edit, editing] = useState(false);
  const guard=useUnsavedChanges(false);
  const action = useAction();
  const a = read.data;
  if (!a) return <ReadStatus {...read} label="Article" />;
  const editable=lens.full && at===latest && ctx.scope.asOfTurnSeq==null && !ctx.scope.readOnly;
  const lock = editable && a.protectedUnknowns?.find(l => l.status === "locked");
  const before = a.compare;
  const changed = before?.markdown !== a.markdown || before?.title !== a.title;
  return <div class="stack">
    <div class="row">
      <h2>{words(a.title, "Wiki article")}</h2>
    </div>
    <div class="wiki-strip">
      <strong>Activation &amp; Visibility</strong>
      <Activation entry={{...a,presencePolicy:a.nativeActivation?.presencePolicy,paused:a.nativeActivation?.paused}}/>
      {a.epistemicTier && <span>{tiers[a.epistemicTier]}</span>}
      {a.needsPublicReview && <span>Needs Public Review</span>}
    </div>
    <div class="row">
      {editable && <>
        <button aria-pressed={!!lock} disabled={action.busy} onClick={() => void action.run(async () => {
          await lens.post(base + "/protected-unknowns" + (lock ? "/" + enc(lock.lockId) : ""), lock ?
            { status: "released", confirmProtectedUnlock:true, expectedHeadSeq: head } : { subject: a.title, scopeTags: [a.slug], expectedHeadSeq: head },
            undefined, lock ? "PATCH" : "POST");
          refresh();
        })}>{lock && "🔒 "}Protected Mystery (Do Not Resolve)</button>
        {a.markdownTemplate !== undefined && <button aria-pressed={edit} onClick={() => guard(()=>editing(!edit))}>
          {edit ? "Close Editor" : "Edit Article"}</button>}
      </>}
    </div>
    {action.error && <p role="alert">{explain(action.error)}</p>}
    <div class="row">
      {a.attributions?.map(t=><span class="pill">{t.hops>0 && "Inherited by · "}{words(t.header,"Origin")}</span>)}
      {a.diamondConflict && <span class="pill" data-tone="warn">Diamond Conflict</span>}
      {a.epistemicTier==="shared_belief" && a.overriddenAtNarrowerScope===true && <span class="pill">Overridden at narrower scope</span>}
    </div>
    {editable && a.epistemicTier==="objective_truth" &&
      <Continuity {...ctx} slug={slug} body={a.markdownTemplate ?? a.markdown} fence={a.retconFence}/>}
    {editable && a.legacyTriggerFacet && <LegacyTriggers {...ctx} slug={slug} rule={a.legacyTriggerFacet}/>}
    {edit && editable && <EditArticle ctx={ctx} article={a} />}
    {compare != null && <div class="wiki-card">
      <h3>{turn(before?.asOfTurnSeq ?? compare)} → {turn(at)} · {changed ? "Changed" : "Unchanged"}</h3>
      {changed && <div class="split">
        <section><strong>Before</strong>{before ? <><h4>{words(before.title, "Article")}</h4><Prose text={before.markdown} ctx={ctx} /></> : <p>No earlier article.</p>}</section>
        <section><strong>After</strong><h4>{words(a.title, "Article")}</h4><Prose text={a.markdown} ctx={ctx} /></section>
      </div>}
    </div>}
    <div class="wiki-body">
      {a.entityId &&
        <Infobox {...ctx} at={at} entityId={a.entityId} realityId={realityId} />}
      <article class="stack">
        <Prose text={a.markdown} ctx={ctx} />
        <h3>Backlinks</h3>
        <div class="row">{a.backlinks.length ? a.backlinks.map(l => <button class="pill" onClick={() => open(l.slug)}>
          {words(l.title, "Backlink")} {words(l.sectionAnchor, "")}</button>) : <small>No backlinks at this turn.</small>}</div>
        {a.timeline.length > 0 && <details><summary>Article timeline</summary>
          {a.timeline.map(m => <p>{turn(m.turnSeq)} · {words(m.summary, "Story event")}</p>)}</details>}
      </article>
    </div>
  </div>;
}

export interface LivingWikiPostureProps extends StudioScope { focusId?: string; subRoute?: string; asOfTurnSeq?: number; readOnly?: boolean|string }
function retconTab() {
  return typeof location!=="undefined" && new URLSearchParams(location.hash.split("?")[1]).get("tab")==="retcons";
}
function Library({p,reader,mode,chooseMode}:{p:LivingWikiPostureProps;reader:Reader;mode:string;chooseMode(mode:string):void}) {
  const base=branchPath(p);
  const lensQuery={lens:mode.startsWith("character:") ? "character" : mode,
    characterSeatId:mode.startsWith("character:") ? mode.slice(10) : undefined};
  const lens=reader.lens(mode==="omniscient",lensQuery.characterSeatId);
  const pages=usePages(),books=usePages(),id=useId();
  const guard=useUnsavedChanges(false);
  const [q,find]=useState(""),[bookQuery,search]=useState(""),[tier,choose]=useState("");
  const [selected,book]=useState<Collection>();
  const [view,filter]=useState<View>(retconTab() ? "retcons" : "all");
  const [cut,travel]=useState<number>(),[compare,versus]=useState<number>();
  const [slug,select]=useState(p.focusId);
  const [zone,drill]=useState<"shelf"|"entries"|"reading">(p.focusId ? "reading" : retconTab() ? "entries" : "shelf");
  const [requested,show]=useState(p.subRoute==="collections" ? 1 : p.subRoute==="governance" ? 2 : 0);
  const [tool,setTool]=useState<string|undefined>(p.subRoute);
  const [popover,reveal]=useState<"lens"|"history">();
  const [wizard,bind]=useState(false);
  const shelf=useRef<HTMLDivElement>(null);
  const [wide,resize]=useState(false);
  useLayoutEffect(()=>{
    const observer=new ResizeObserver(([entry])=>resize(entry.contentRect.width>=920));
    observer.observe(shelf.current!);
    return ()=>observer.disconnect();
  },[]);
  const live=p.asOfTurnSeq==null && !p.readOnly && cut==null;
  const manage=live && lens.full;
  const tabs=["World Books","Activation Tester","Proposals & Retcons"];
  const visibleTabs=manage ? [0,1,2] : [0,2];
  const tab=visibleTabs.includes(requested) ? requested : 0;
  const activeTab=visibleTabs.indexOf(tab);
  const desktop=useDesktop();
  const testing=manage && tab===1;
  const showShelf=testing ? desktop : tab===0 && (wide || zone==="shelf");
  const collectionId=selected?.collectionId;
  function reset() {pages.reset();select(undefined);setTool(undefined);}
  function browse(next:View,row?:Collection) {
    guard(()=>{book(row);filter(next);find("");choose("");reset();drill("entries");show(0);reveal(undefined);});
  }
  useEffect(()=>{
    const sync=()=>{if (retconTab()) browse("retcons");};
    window.addEventListener("hashchange",sync);
    return ()=>window.removeEventListener("hashchange",sync);
  },[]);
  const latest=useRead(signal=>lens.get<KeysetPageReply<Link>>(base+"/wiki/articles"+query({
    ...lensQuery,asOfTurnSeq:p.asOfTurnSeq,limit:50}),signal),[base,p.asOfTurnSeq,mode]);
  const head=latest.data?.asOfTurnSeq,state=latest.data?.asOfStateSeq;
  const at=cut ?? head;
  const booking=showShelf && lens.full;
  const collections=useRead(async signal=>booking ? collectionPage(await lens.get<CollectionPage<Collection>>(
    base+"/wiki/collections"+query({q:bookQuery.trim() || undefined,cursor:books.cursor,limit:50,asOfTurnSeq:cut ?? p.asOfTurnSeq}),
    signal)) : undefined,[booking,base,bookQuery,books.cursor,cut,p.asOfTurnSeq],bookQuery ? 180 : 0);
  const currentBook=collections.data?.items.find(row=>row.collectionId===collectionId) ?? selected;
  const filtered=!!(collectionId || tier || q || view!=="all" || pages.cursor || cut!=null);
  const page=useRead(async signal=>filtered && state!=null && tab===0 ?
    lens.get<KeysetPageReply<Link>>(base+"/wiki/articles"+query({...lensQuery,cursor:pages.cursor,
      asOfTurnSeq:cut,asOfStateSeq:cut==null ? state : undefined,limit:50,collectionId,tier:tier || undefined,
      q:q.trim() || undefined,retconsOnly:view==="retcons" ? "true" : undefined,needsPublicReview:view==="review" ? "true" : undefined}),signal) :
    undefined,[base,state,pages.cursor,collectionId,tier,q,view,cut,tab],q ? 180 : 0);
  const data=filtered ? page.data : latest.data;
  function open(next:string) {guard(()=>{select(next);show(0);setTool(undefined);drill("reading");});}
  function refresh(next?:string) {
    if (next) {select(next);show(0);setTool(undefined);drill("reading");}
    latest.refresh();collections.refresh();page.refresh();
  }
  const ctx:Context={base,reader,scope:p,lens,head:state ?? 0,latest:head ?? 0,open,refresh,
    collectionId,titles:new Map(data?.items.map(a=>[a.slug,a.title]))};
  const actions=useBookActions(ctx);
  const busy=actions.busy || state==null;
  const label=currentBook?.title ?? views[view];
  const current=slug ?? data?.items[0]?.slug;
  const edit=(name:string)=>guard(()=>{setTool(name);drill("reading");reveal(undefined);show(0);});
  const selectTab=(index:number)=>guard(()=>{show(visibleTabs[index]);reveal(undefined);setTool(undefined);});
  return <div class="wiki-workspace" ref={shelf}>
    <header class="wiki-header">
      <SectionTabs id={id} label="World Books" titles={visibleTabs.map(i=>tabs[i])}
        active={activeTab} select={selectTab}/>
      <div class="row">
        <button aria-expanded={popover==="lens"} onClick={()=>reveal(popover==="lens" ? undefined : "lens")}>Lens</button>
        <button aria-expanded={popover==="history"} onClick={()=>reveal(popover==="history" ? undefined : "history")}>
          History · {at==null ? "Loading…" : turn(at)} ▾</button>
      </div>
      {popover && <div class="wiki-popover wiki-card stack" onKeyDown={e=>{if (e.key==="Escape") reveal(undefined);}}>
        {popover==="lens" ? <>
          {reader.open && <button aria-pressed={mode==="omniscient"} onClick={()=>guard(()=>chooseMode("omniscient"))}>Omniscient Master Bible</button>}
          <button aria-pressed={mode==="spoiler_safe"} onClick={()=>guard(()=>chooseMode("spoiler_safe"))}>Spoiler-Safe Reader View</button>
          {reader.open && <CharacterPicker reader={reader} scope={p} label="As Known By" selected={lensQuery.characterSeatId}
            choose={actor=>guard(()=>chooseMode("character:"+actor))}/>}
          {(lens.full || lens.step) && live && <button onClick={()=>edit("perspectives")}>Character Perspectives</button>}
        </> : at==null || head==null ? <ReadStatus label="History" {...latest}/> : <>
          <label>As of {turn(at)}<input type="range" value={at} min={0} max={head} onInput={e=>{
            const n=e.currentTarget.valueAsNumber;
            guard(()=>{reset();travel(n===head ? undefined : n);books.reset();show(0);});
          }}/></label>
          <button aria-pressed={compare!=null} onClick={()=>versus(compare==null ? Math.max(0,at-1) : undefined)}>Compare Turns</button>
          {compare!=null && <label>Compare with {turn(compare)}<input type="range" min={0} max={head} value={compare}
            onInput={e=>versus(e.currentTarget.valueAsNumber)}/></label>}
          <button onClick={()=>guard(()=>{travel(undefined);versus(undefined);pages.reset();books.reset();refresh();reveal(undefined);})}>
            {p.asOfTurnSeq==null ? "Latest turn" : "Return to "+turn(head)}</button>
        </>}
        <button onClick={()=>reveal(undefined)}>Done</button>
      </div>}
    </header>
    {cut!=null && <p>Reading {turn(cut)} · Read only</p>}
    {wizard && manage && <BindingWizard {...ctx} collectionId={collectionId} close={()=>bind(false)}/>}
    <div id={id} role="tabpanel" aria-labelledby={id+"-"+activeTab}>
      {tab===2 ? state==null ? <ReadStatus {...latest} label="World Books"/> :
        manage ? <WikiGovernance {...ctx} retcons={()=>browse("retcons")}/> :
          <p>Proposals and retcons require the owner’s open lens at the latest turn.</p> :
        <>
          {manage && actions.status}
          {!latest.data && <ReadStatus {...latest} label="World Books"/>}
          <div class={testing ? "wiki-zones with-tester" : "wiki-zones"}>
            {showShelf && <aside key="shelf" class="stack bookshelf">
              <h3>Smart Views</h3>
              {Object.entries(views).filter(([key])=>key==="all" || lens.full).map(([key,title])=>
                <button key={key} aria-pressed={!selected && view===key} onClick={()=>browse(key as View)}>{title}</button>)}
              {booking && <>
                <label>Find a book<input type="search" value={bookQuery} onInput={e=>{search(e.currentTarget.value);books.reset();}}/></label>
                {!collections.data ? <ReadStatus {...collections} label="Books"/> : <>
                  {(books.previous || collections.data.nextCursor) && <small>Counts on this page</small>}
                  <Books rows={collections.data.items} current={collectionId} busy={busy} open={row=>browse("all",row)}
                    toggle={manage ? row=>guard(()=>void actions.triage(row,enabled(row) ? "archive_book" : "enable_book")) : undefined}/>
                  <PageButtons {...books} next={collections.data.nextCursor}/>
                </>}
              </>}
              {manage && <>
                {state!=null && <details><summary>New Book</summary>{actions.form()}</details>}
                <button onClick={()=>edit("templates")}>Dossier Templates</button>
                <button disabled={busy} onClick={()=>bind(true)}>Graph-Binding Wizard</button>
              </>}
            </aside>}
            {testing && <WikiActivationSimulator key="tester" {...ctx} head={state}/>}
            {!testing && (wide || zone==="entries") && <section class="stack book-entries" key="entries">
              {!wide && <button onClick={()=>guard(()=>drill("shelf"))}>← Back to Bookshelf</button>}
              <h2>{label}</h2>
              {currentBook && manage && state!=null && <BookHeader book={currentBook} actions={actions} key={collectionId}/>}
              <div class="row">
                <input type="search" aria-label="Search entries" placeholder="Search entries" value={q} onInput={e=>{
                  const next=e.currentTarget.value;guard(()=>{find(next);reset();});
                }}/>
                {manage && <button disabled={busy} onClick={()=>edit("create")}>New Article</button>}
              </div>
              <select aria-label="Visibility" value={tier} onChange={e=>{
                const next=e.currentTarget.value;guard(()=>{choose(next);reset();});
              }}><option value="">All visible tiers</option>
                {Object.entries(tiers).filter(([k])=>lens.full || k!=="meta_secret").map(([k,v])=><option value={k}>{v}</option>)}
              </select>
              {!data ? latest.data && <ReadStatus {...page} label="Entries"/> : <>
                {view==="review" && manage && <ReviewPage key={data.asOfStateSeq+":"+pages.cursor} ctx={ctx} rows={data.items}/>}
                <Entries rows={data.items} current={current} busy={busy} open={open}
                  toggle={manage ? entry=>guard(()=>void actions.toggle(entry)) : undefined}/>
                <PageButtons {...pages} next={data.nextCursor} move={cursor=>guard(()=>{pages.move(cursor);select(undefined);setTool(undefined);})}/>
              </>}
            </section>}
            {!testing && (wide || zone==="reading") && <section class="stack book-reader" key="reader">
              {!wide && <button onClick={()=>guard(()=>{drill("entries");setTool(undefined);})}>← Back to {label}</button>}
              {state!=null && (tool==="templates" && manage ? <Templates {...ctx}/> :
                tool==="create" && manage ? <EditArticle ctx={ctx}/> :
                tool==="perspectives" && live ? <Perspectives ctx={ctx}/> :
                current && data && at!=null ? <Reading key={current} ctx={ctx} slug={current} at={at} compare={compare}
                  realityId={data.realityId} lensQuery={lensQuery}/> :
                data ? <div class="wiki-card"><p>Choose another book or change your search.</p></div> : !wide && <ReadStatus {...page} label="Entries"/>)}
            </section>}
          </div>
        </>}
    </div>
  </div>;
}
function Lenses({p,reader}:{p:LivingWikiPostureProps;reader:Reader}) {
  const [mode,choose]=useState(reader.open ? "omniscient" : "spoiler_safe");
  return <section class="living-wiki">
    <Library key={JSON.stringify([mode,p.focusId,p.subRoute,p.asOfTurnSeq])} p={p} reader={reader} mode={mode} chooseMode={choose}/>
  </section>;
}
export function LivingWikiPosture(p: LivingWikiPostureProps) {
  return <WithReader scope={p}>{reader => <Lenses p={p} reader={reader} />}</WithReader>;
}

function ReviewPage({ctx,rows}:{ctx:Context;rows:readonly Link[]}) {
  const act=useAction(),[selected,choose]=useState<string[]>([]),[done,record]=useState(0);
  return <details class="wiki-card"><summary>Review this book · {rows.length} on page</summary>
    <p>Choose articles to move into Objective Truth. This makes their public text available to readers.</p>
    {rows.map(a=><label><input type="checkbox" checked={selected.includes(a.slug)} disabled={act.busy}
      onChange={e=>choose(e.currentTarget.checked ? [...selected,a.slug] : selected.filter(v=>v!==a.slug))}/>{a.title}</label>)}
    <button disabled={act.busy || !selected.length || !!done} onClick={()=>void act.run(async()=>{
      let head=ctx.head;
      for (const slug of selected) {
        const result=await ctx.lens.post<{headSeq:number}>(ctx.base+"/wiki/articles/"+enc(slug),
          {expectedHeadSeq:head,epistemicTier:"objective_truth",needsPublicReview:false},undefined,"PATCH");
        head=result.headSeq;record(n=>n+1);
      }
      ctx.refresh();
    })}>Approve selected articles</button>
    {done>0 && <p role="status">{done} approved</p>}
    {act.error && <p role="alert">{explain(act.error)} <button onClick={()=>ctx.refresh()}>Refresh</button></p>}
  </details>;
}

function Perspectives({ctx}:{ctx:Context}) {
  type Belief={claimMd:string;stance:string;claimFacet:string;reality?:{title:string;markdown:string;slug:string}[];
    provenance:{summaryMd:string}[]};
  const [actor,pick]=useState(ctx.lens.step ?? ""),[q,find]=useState(""),[people,cast]=useState<readonly Person[]>([]);
  const pages=usePages();
  const view=useRead(async signal=>actor ? ctx.lens.get<KeysetPageReply<Belief>>(ctx.base+"/wiki/perspectives/"+enc(actor)+
    query({q,limit:25,cursor:pages.cursor,asOfStateSeq:ctx.head,lens:ctx.lens.full ? "omniscient" : "character",
      characterSeatId:ctx.lens.full ? undefined : actor}),signal) : undefined,[actor,ctx.head,q,pages.cursor],q ? 180 : 0);
  const name=people.find(p=>p.entityId===actor)?.canonicalName;
  return <section class="stack">
    {ctx.lens.full && <CharacterPicker reader={ctx.reader} scope={ctx.scope} selected={actor} choose={id=>{pick(id);pages.reset();}}
      label="Compare Reality vs." onPeople={cast}/>}
    {actor && <>
      <input type="search" aria-label="Search character beliefs" value={q} onInput={e=>{find(e.currentTarget.value);pages.reset();}}/>
      {!view.data ? <ReadStatus label="Perspectives" {...view}/> : <>
        {!view.data.items.length && <p>No recorded beliefs found.</p>}
        {view.data.items.map(b=><div class="wiki-card split">
          {ctx.lens.full && <article><h3>Objective Truth</h3>
            {b.reality?.length ? b.reality.map(r=><><button onClick={()=>ctx.open(r.slug)}>{r.title}</button><Prose ctx={ctx} text={r.markdown}/></>) :
              <small>No linked objective account.</small>}
          </article>}
          <article><h3>{name ?? "Character perspective"}</h3><span class="pill">{words(b.claimFacet,"Belief")} · {b.stance}</span>
            <p>{b.claimMd}</p>{b.provenance?.map(p=><small>{p.summaryMd}</small>)}</article>
        </div>)}
        <PageButtons {...pages} next={view.data.nextCursor}/>
      </>}
    </>}
  </section>;
}
