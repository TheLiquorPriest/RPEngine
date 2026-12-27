// UX §§3.2–3.5, 5, 10–12 and API §§1–5, 10–12. One reader per viewer and branch.
// The shell supplies live parts and navigation. Never open a second transport or replay a write.
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { KeysetPageReply } from "../../kernel/types";
import { ReceiptPortal, Receipts, useReceipts } from "../shell/ReceiptPortal";
import { ShowrunnerGateContext } from "../shell/lens";
import { allPages } from "../library/client";
import { Dialog } from "../components";
import { Swatch } from "../stage/MindControls";
import { useMode, type Voice } from "../tokens";
import { explain, StudioError, words } from "../workshop/http";
import { ReadStatus, useAction, useRead } from "../workshop/state";
import { mintClientOpId, type WaitingDecisionItem, type ResolveDecisionReply } from "../live-store";
import { ChronicleCanvas, type CastColorTarget, type SentInput, compileDisplayStyles, type DisplayStyle } from "./ChronicleCanvas";
import { SkipPreviewDialog } from "./SkipPreviewDialog";
import { FiveChannelComposer } from "./FiveChannelComposer";
import { QuickDockRead } from "./MyWorldQuickDock";
import { PovFolioDrawer } from "./PovFolioDrawer";
import { ReadingComfort, readComfort, type Settings, type Snippet } from "./ReadingComfort";
import { RecoveryCard, useDesktop, type ActionHost } from "./TurnActions";
import { createHttpPlayClient, encode, route, type PlayClient, type PlayPostureProps, type TurnInput, type AuthorChannels } from "./client";
import { LiveTurnStage, NeedsYouNow } from "./LiveTurnStage";
import { faultKey, useLiveTurn, usePlayStore, useSeatDecision } from "./liveTurn";
import { ChangesTray, SceneBrief, SceneStrip, useSceneInfo, TableChip, type Round } from "./SceneTools";
import { restoreAnchor, saveAnchor, useChronicle, usePlayerDraft, type Anchor } from "./window";

export type PlayReturn={route:string;anchor?:Anchor;focus?:"folio"|"speaker";speaker?:{turn:string;index:number};lens:string;reality?:string};
interface ReaderProps extends PlayPostureProps {
  back?:PlayReturn;
  rememberPlay?(target?:PlayReturn):void;
  liveBeat?:number;
  povStatus?:import("preact").ComponentChildren;
  colorTarget?:CastColorTarget;
  onColorTarget?(target?:CastColorTarget):void;
  postureMode?: PlayPostureProps["defaultPostureMode"];
  asOfTurnSeq?: number;
  jumpFrom?: Anchor;
}

export function PlayPosture(props: ReaderProps) {
  const { worldId, branchId, explicitStepSeatId, principalKind } = props;
  const veilOpen = principalKind === "owner" && !!props.veilOpen;
  const key = JSON.stringify(["play", worldId, branchId, principalKind, veilOpen, explicitStepSeatId, ...props.asOfTurnSeq == null ? [] : [props.asOfTurnSeq]]);
  return <Reader key={key} {...props} veilOpen={veilOpen} storageKey={key} />;
}

function ColorEditor({target,client,voice,expectedHeadSeq,close,changed}:{
  target:CastColorTarget; client:PlayClient; voice:Voice; expectedHeadSeq:number; close():void; changed():void;
}) {
  const {busy,error,run}=useAction();
  const {actorId,color,name}=target;
  return <Dialog title={"Change Cast Color · "+name} close={close} busy={busy}>
    <Swatch {...{actorId,busy,client}} speakerColor={color} surfaceVoice={voice}
      checkPath="/cast/color-check" epoch={expectedHeadSeq} save={speakerColorOklch=>void run(async()=>{
        const saved=await client.write<{actorId:string;speakerColor:string}>("/cast/"+encode(actorId)+"/settings",
          {speakerColorOklch,expectedHeadSeq},undefined,"PATCH");
        if (saved.actorId!==actorId || saved.speakerColor!==speakerColorOklch)
          throw Error("The saved color did not match your selection. Check the character and try again.");
        changed();
        close();
      })}/>
    {busy && <p role="status">Saving color…</p>}
    {error && <p role="alert">{explain(error)}</p>}
  </Dialog>;
}

interface Actor {
  entityId:string; canonicalName:string; knownName?:string; known_name?:string;
  speakerColor?:string; portraitSha256?:string; demeanor?:string; role?:string;
}
// The reader and the shell's empty-scene persona picker can request the same
// roster. Each viewer-scoped client retains only its latest branch revision.
type Roster={key:string;controller:AbortController;read:Promise<Map<string,Actor>>;readers:number;ready:boolean};
const rosters=new WeakMap<PlayClient,Roster>();
export async function playCast(client:PlayClient,worldId:string,branchId:string,at:number,signal:AbortSignal) {
  signal.throwIfAborted();
  const key=JSON.stringify([worldId,branchId,at]);
  let roster=rosters.get(client);
  if (roster?.key!==key) {
    const controller=new AbortController();
    // /cast puts the viewer's projected display name in canonicalName.
    // Retain only dialogue fields from the larger Showrunner records.
    const read=allPages<Actor>(client,"/cast?asOfStateSeq="+at+"&limit=200",controller.signal)
      .then(rows=>new Map(rows.map(({entityId,canonicalName,known_name,knownName,speakerColor,portraitSha256,demeanor,role})=>
        [entityId,{entityId,canonicalName,knownName:known_name ?? knownName ?? canonicalName,speakerColor,portraitSha256,demeanor,role}])));
    roster={key,controller,read,readers:0,ready:false};
    rosters.set(client,roster);
  }
  const entry=roster;
  entry.readers++;
  const release=()=>{
    if (--entry.readers || entry.ready) return;
    if (rosters.get(client)===entry) rosters.delete(client);
    entry.controller.abort();
  };
  signal.addEventListener("abort",release,{once:true});
  try {
    const actors=await entry.read;
    entry.ready=true;
    return actors;
  } finally {
    signal.removeEventListener("abort",release);
    if (!signal.aborted) release();
  }
}

function Reader(props: ReaderProps & { storageKey: string; veilOpen: boolean }) {
  const { worldId, branchId, seatId, principalKind, veilOpen, storageKey, active = true, live } = props;
  const readOnly=!!props.readOnly || props.asOfTurnSeq!=null;
  const owner = principalKind === "owner" && !readOnly;
  const gate = useContext(ShowrunnerGateContext);
  const onRequestShowrunner = owner ? props.onRequestShowrunner ?? gate?.requestShowrunner : undefined;
  const wide=useDesktop();
  const store = usePlayStore(worldId, branchId, veilOpen, owner && active ? props.connection : undefined);
  const board = props.onOpenLiveBoard ?? (() => props.onNavigate(route(props, "stage/live")));
  const client = useMemo(() => props.client ?? createHttpPlayClient(props), [props.client, seatId]);
  // The journal is a character's view even when the host is running the table with the Veil open.
  const pov = useMemo(() => props.povClient ?? (veilOpen && seatId && !props.client ?
    createHttpPlayClient({ ...props, veilOpen: false }) : client), [client, props.povClient, seatId]);
  const jump=props.jumpTurnSeq ?? Number(new URLSearchParams(location.hash.split("?")[1]).get("turn"));
  const original=useMemo(()=>props.jumpFrom ?? restoreAnchor(storageKey),[storageKey,props.jumpFrom]);
  const returning=props.back?.route===location.hash ? props.back : undefined;
  const anchor=returning?.anchor ?? (jump>0 ? {seq:jump,offset:0} : original);
  const [back,remember]=useState(()=>{
    const prior=original && original.seq!==jump ? original : restoreAnchor(storageKey+":prior");
    return prior && jump>0 && prior.seq>jump ? {prior,jump} : undefined;
  });
  const position = useRef(anchor);
  const following = useRef(!anchor);
  const shelf = useChronicle(client, props.initialPage, active, position, Math.max(live?.headSeq ?? 0, store?.headStateSeq ?? 0), following);
  const { page } = shelf;
  const reader=useRef<HTMLDivElement>(null);
  const [jumpBeat,jumpLive]=useState<number>();
  useLayoutEffect(()=>{
    if (active && props.liveBeat!=null && !returning) jumpLive(props.liveBeat);
  },[active,props.liveBeat]);
  const wasActive=useRef(false);
  const restored=useRef<{suppressTailFollow?:boolean;point?:Anchor;rows?:typeof page;focus?:PlayReturn["focus"];speaker?:PlayReturn["speaker"]}>({});
  if (active && !wasActive.current && returning) {
    following.current=false;
    position.current=returning.anchor;
    restored.current={suppressTailFollow:true,point:returning.anchor,rows:page,focus:returning.focus,speaker:returning.speaker};
  }
  wasActive.current=active;
  const target=restored.current.rows===page ? restored.current.point ?? shelf.target : shelf.target;
  // The canvas can receive a native scroll event for its own correction.
  // Preserve a near-tail bookmark until the reader deliberately moves again.
  useLayoutEffect(()=>{
    if (!active || !restored.current.suppressTailFollow || !restored.current.point || !page) return;
    const el=reader.current?.querySelector<HTMLElement>(".play-scroll");
    if (!el) return;
    const listeners=new AbortController(),{signal}=listeners;
    const resume=()=>{restored.current.suppressTailFollow=false;listeners.abort();};
    el.addEventListener("scroll",()=>{following.current=false;},{signal});
    for (const type of ["wheel","keydown","touchstart","pointerdown"]) {
      reader.current?.addEventListener(type,resume,{capture:true,passive:true,signal});
    }
    return ()=>listeners.abort();
  },[active,!!page]);
  const leave=(focus?:PlayReturn["focus"])=>{
    following.current=false;
    const point=position.current && {...position.current};
    saveAnchor(storageKey,point);
    const reality=new URLSearchParams(location.hash.split("?")[1]).get("realityId") ?? props.sceneInfo?.person?.data?.realityId;
    const activeQuote=reader.current?.querySelector(".play-quote[aria-expanded=true]");
    const chapter=activeQuote?.closest<HTMLElement>("[data-turn]");
    const speaker=activeQuote && chapter?.dataset.turn ? {turn:chapter.dataset.turn,
      index:Array.from(chapter.querySelectorAll(".play-quote")).indexOf(activeQuote)} : undefined;
    props.rememberPlay?.({route:location.hash,anchor:point,focus,speaker,lens:storageKey,reality});
  };
  function worldLink(path:string) {
    const query=new URLSearchParams();
    const reality=new URLSearchParams(location.hash.split("?")[1]).get("realityId") ?? props.sceneInfo?.person?.data?.realityId;
    if (reality) query.set("realityId",reality);
    if (props.asOfTurnSeq!=null) query.set("asOfTurnSeq",String(props.asOfTurnSeq));
    return route(props,"world/"+path)+(query.size ? "?"+query : "");
  }
  function world(path:string,focus:PlayReturn["focus"]) {
    leave(focus);
    props.onNavigate(worldLink(path));
    if (!wide) open(false);
  }
  const openMind=(id:string)=>world("cast/"+encode(id),"speaker");
  useLayoutEffect(()=>{
    if (!active) return;
    if (returning) props.rememberPlay?.();
    const capture=(e:MouseEvent)=>{
      const a=e.target instanceof Element && e.target.closest("a");
      if (!a || !a.hash.startsWith(route(props,"world")) || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      leave(a.closest(".my-world") ? "folio" : undefined);
    };
    document.addEventListener("click",capture);
    return ()=>document.removeEventListener("click",capture);
  },[active,storageKey,props.sceneInfo,wide]);
  useLayoutEffect(()=>{
    if (!active || !page) return;
    const root=reader.current;
    const focus=restored.current.focus;
    if (focus) {
      const destination=focus==="folio" ? ".play-tools [aria-expanded]" : ".play-scroll";
      const speaker=restored.current.speaker;
      const quote=speaker && root?.querySelectorAll<HTMLElement>('[data-turn="'+speaker.turn+'"] .play-quote')[speaker.index];
      const el=quote ?? root?.querySelector<HTMLElement>(destination);
      if (el) {el.tabIndex=0;el.focus({preventScroll:true});}
      restored.current.focus=undefined;
    }
    if (!jumpBeat) return;
    const row=root?.querySelector<HTMLElement>('[data-turn="'+jumpBeat+'"] .play-beat:not(.play-author),.play-draft[aria-label="Reply in progress"]');
    if (row) {
      following.current=false;
      row.scrollIntoView({block:"start"});
      jumpLive(undefined);
    } else if (!shelf.loading && !shelf.failure && shelf.newer) void shelf.load("latest");
    else if (!shelf.newer && root && page.items.length) {
      // Reveal the last virtualized chapter before locating its first beat.
      const el=root.querySelector(".play-scroll");
      if (el) el.scrollTop=el.scrollHeight;
    }
  },[active,page,jumpBeat,shelf.loading,live?.activeTurn?.completedBeats.length]);
  useLayoutEffect(()=>{
    if (!active || !jumpBeat) return;
    const root=reader.current;
    if (!root) return;
    const observer=new MutationObserver(()=>{
      const beat=root.querySelector<HTMLElement>('[data-turn="'+jumpBeat+'"] .play-beat,.play-draft[aria-label="Reply in progress"]');
      if (beat) {following.current=false;beat.scrollIntoView({block:"start"});jumpLive(undefined);observer.disconnect();}
    });
    observer.observe(root,{childList:true,subtree:true});
    return ()=>observer.disconnect();
  },[active,jumpBeat]);
  const pointOfView=useRead(async signal=>active && !readOnly ?
    client.get<{activePovEntityId:string|null}>("/pov",signal) : undefined,[client,active,readOnly,seatId]);
  const latest = page?.asOfTurnSeq ?? 0;
  const scene=live?.scene ?? page?.scene;
  const head = page?.headSeq ?? 0;
  const expectedHeadSeq = Math.max(page?.headSeq ?? 0, live?.headSeq ?? 0, store?.headStateSeq ?? 0);
  const at=props.asOfStateSeq ?? head;
  const localInfo=useSceneInfo(pov,props.sceneInfo || !active || !page ? undefined : at,seatId,
    page?.items.at(-1)?.beats.findLast(b=>b.placeId)?.placeId ?? undefined,props.asOfTurnSeq!=null);
  const info=props.sceneInfo ?? localInfo;
  const [folio, open] = useState(false);
  useLayoutEffect(()=>{if (!active && !wide) open(false);},[active,wide]);
  const assistant=!!props.assistantOpen;
  const [visited,visit]=useState(false);
  useEffect(()=>{if (wide && assistant) visit(true);},[wide,assistant]);
  const [brief,briefing]=useState(false);
  const [focalizer,focus]=useState("");
  const posture=props.postureMode ?? props.defaultPostureMode;
  const book=posture==="book_showrun" && !seatId;
  const vtt=props.asOfTurnSeq==null && (posture==="vtt_table" || !posture && principalKind==="seat_player");
  const table=useRead(async signal=>active && vtt ? client.get<Round>("/table-turn",signal) : undefined,[client,head,active,vtt]);
  const stageMove=!!table.data && table.data.mode!=="free_form";
  const staged = stageMove && seatId ? table.data?.staged.find(move => move.seatId===seatId && move.ready) : undefined;
  const order=table.data?.turnOrderSeatIds;
  const waiting=table.data?.mode==="turn_order" && order?.[(table.data.roundSeq-1)%order.length]!==seatId;
  useEffect(()=>{ if (assistant) {if (!wide) open(false);briefing(false);} },[assistant,wide]);
  const [comfort, adjust] = useState(false);
  const session = useRead(async signal => {
    if (!readOnly && active) return client.sessionId ? client.sessionId() :
      (await client.settings.get<{sessionId: string}>("/auth/session",signal)).sessionId;
  },[readOnly,client,active]);
  const draftKey = session.data && JSON.stringify(["play.draft",session.data,worldId,branchId,principalKind]);
  const drafts = usePlayerDraft(draftKey,props.explicitStepSeatId ?? seatId);
  const {text:draft,edit} = drafts;
  const [hold,setHold] = useState(false);
  const [sent,echo] = useState<SentInput>();
  const [heldTake, rememberHold] = useState<string>();
  const seat = useRead(async signal => {
    if (!active || readOnly || !seatId || !page) return undefined;
    try {
      return await pov.get<{inTheWorld?: {understudyMode?:string}}>("/cast/"+encode(seatId)+"/mind?limit=1&asOfStateSeq="+head,signal);
    } catch (error) {
      if (error instanceof StudioError && error.error.code === "not_found") return undefined;
      throw error;
    }
  },[pov,seatId,active,readOnly,!!page,head]);
  const delegated = seat.data?.inTheWorld?.understudyMode === "free";
  const [prefill, prefix] = useState("");
  const [notice, announce] = useState("");
  const [sending, sendingTurn] = useState(false);
  const portal=useContext(Receipts);
  const local=useReceipts(storageKey);
  const offer=portal ?? local.show;
  const work = useLiveTurn({ client, store, live, page, latest, load: shelf.load, draft, edit, offer, owner,
    follow() { following.current = true; } });
  const { recovery } = work;
  const view = store?.snapshot;
  const run = view?.veil === "showrunner" ? view.runEnvelope : undefined;
  useEffect(() => {
    const committed = heldTake && page?.items.find(turn => turn.activeTakeId === heldTake);
    if (heldTake && (run?.takeId === heldTake && run.workflowId === "line" || committed && committed.workflowKind === "line")) {
      announce("Resolved as quick line · No outline to hold.");
      rememberHold(undefined);
    }
  },[heldTake,run?.takeId,run?.workflowId,page]);
  useLayoutEffect(() => {
    if (!sent) return;
    if (recovery?.faultKind === "stopped" || work.turn && work.turn.turnSeq === sent.turnSeq &&
        work.turn.takeId !== sent.takeId || latest >= sent.turnSeq && page?.items.some(turn =>
        turn.turnSeq === sent.turnSeq && (turn.authorChannelSummary || turn.activeTakeId !== sent.takeId))) echo(undefined);
  },[sent,recovery?.faultKind,work.turn?.takeId,latest,page]);
  const playerQueue = useSeatDecision(client,!owner && active && !readOnly && !!page,live?.revision);
  const pinned = store?.pendingAnswerPin;
  const shown = useRef<WaitingDecisionItem | undefined>(undefined);
  const next = store?.needsYouNow[0] ?? playerQueue.item;
  const decision = pinned ? (shown.current?.itemId === pinned ? shown.current :
    store?.needsYouNow.find(item=>item.itemId===pinned)) : next;
  shown.current = decision;
  const [overrides, override] = useState<Settings>({});
  const action = useAction();
  const settings = useRead(async signal => {
    if (!active) return;
    const result = await client.settings.get<{ values: Settings }>("/settings/values", signal);
    return result.values;
  }, [client, active]);
  const values = useMemo(() => ({ ...settings.data, ...overrides }), [settings.data, overrides]);
  const reading = useMemo(() => {
    const preferences=readComfort(values);
    return {...preferences,portraits:active && !!settings.data && preferences.portraits};
  }, [values,active,!!settings.data]);
  const styles=useRead(async signal=>{
    if (!active || !settings.data || !reading.displayStyles || !page) return;
    const rules:DisplayStyle[]=[];
    const query=new URLSearchParams({enabled:"true",limit:"100"});
    if (props.asOfTurnSeq!=null) query.set("asOfTurnSeq",String(props.asOfTurnSeq));
    else query.set("asOfStateSeq",String(head));
    for (;;) {
      const result=await client.get<KeysetPageReply<DisplayStyle>>("/display-styles?"+query,signal);
      rules.push(...result.items);
      if (!result.nextCursor) break;
      signal.throwIfAborted();
      query.set("cursor",result.nextCursor);
    }
    return compileDisplayStyles(rules);
  },[client,active,!!settings.data,reading.displayStyles,!!page,head,props.asOfTurnSeq]);
  const snippets = values["ui.composerSnippets"];
  const system = useMode();
  const mode = reading.mode === "world" ? props.mode ?? "light" : reading.mode === "system" ? system : reading.mode;
  const voice = props.surfaceVoice ?? "parchment";
  const actors=useRead(async signal=>active && page ? playCast(client,worldId,branchId,at,signal) : undefined,
    [client,worldId,branchId,at,active,!!page]);
  const portraits=useRead(async signal=>{
    if (!page || !reading.portraits) return;
    const images=await allPages<{targetKind:string;targetId:string;mediaSha256:string}>(client,"/media?asOfStateSeq="+at+"&limit=200",signal);
    return new Map(images.filter(m=>m.targetKind==="entity_portrait").map(m=>[m.targetId,m.mediaSha256]));
  },[client,reading.portraits,!!page,at]);
  const newest = page?.items.at(-1);
  const phase1 = live?.phaseB1Status ?? (newest?.turnSeq === latest ? newest.phaseB1Status : undefined);
  const phase2 = live?.phaseB2Status ?? (newest?.turnSeq === latest ? newest.phaseB2Status : undefined);
  // The active scene can still point at the last committed turn while the
  // next reply starts. Its first snapshot can also contain that old draft.
  const settled=live?.turnSeq===latest && (!live.working || newest?.turnSeq===latest &&
    live.parts?.length===newest.beats.length && live.parts.every((part,i)=>part.prose===newest.beats[i].proseLiteral));
  const parts=work.current || settled || live?.turnSeq!=null && live.turnSeq<latest ? undefined : live?.parts;
  const inProgress = parts?.findIndex(p => p.status !== "released") ?? -1;
  const staging = inProgress >= 0 && !!live?.working;
  const settlement = view?.veil === "showrunner" && veilOpen ? view.settlement : undefined;
  const settling = settlement ? settlement.stage !== "idle" : view?.veil === "down" ?
    view.settlementStatus === "updating" : phase1 === "pending" || phase2 === "pending";
  const status = settling ? settlement && settlement.settlingTurnSeq != null ?
    "Settling Turn #" + settlement.settlingTurnSeq + (settlement.pendingWorldDetailsCount > 0 ?
      " · " + settlement.pendingWorldDetailsCount + " Pending World Details" : "") : "World updating…" : "";
  const faulted = phase1 === "faulted" || phase2 === "faulted";
  const refresh = () => { void store?.refresh(); void shelf.load("refresh"); };
  const host: ActionHost = {
    client, head: expectedHeadSeq, latest, seatId, open: veilOpen, owner, readOnly, key: storageKey, horizon: page?.contextHorizonTurnSeq ?? 0,
    bookmark(turn) {
      void action.run(async () => {
        await client.write("/turns/" + turn.turnSeq + "/bookmark", { bookmarked: !turn.bookmarked }, undefined, "PUT");
        announce(turn.bookmarked ? "Bookmark removed." : "Turn bookmarked.");
        refresh();
      });
    },
    seek(seq) {
      const prior=position.current;
      remember(prior && typeof seq==="number" && seq<prior.seq ? {prior,jump:seq} : undefined);
      void shelf.load(seq);
    },
    changed(seq) {
      if (seq > latest) void shelf.load("latest");
      else refresh();
    },
    undoable(summary, result) {
      if (!result.receiptId) {
        announce("The turn was removed, but the server didn’t return an Undo receipt.");
        return;
      }
      offer({ summary, async undo() {
        await client.write("/receipts/" + encode(result.receiptId) + "/undo", {
          expectedHeadSeq: result.headSeq, realityId: result.realityId,
        });
        void shelf.load("latest");
      } });
    },
    async fork(label, seq) {
      const next = await client.fork(label, seq);
      props.onNavigate(route({ ...props, branchId: next.branchId }));
    },
    prefill: prefix,
    insert: text => edit(old => old ? old + "\n" + text : text),
    notice: announce,
    stopLive: owner && work.current && !work.stopping ? work.stop : undefined, showrunner: onRequestShowrunner,
    fault: work.fault, submit: work.submit, working: !!work.current || !!work.submitting || sending,
  };
  async function save(values: Settings) {
    if (owner) await client.settings.write("/settings/values", { scope: "global", values }, undefined, "PUT");
    override(old => ({ ...old, ...values }));
  }
  const [skip,preview]=useState<{head:number;draft:string;seat?:string;resolve(ms?:number):void}>();
  const finishPreview=(ms?:number)=>{skip?.resolve(ms);preview(undefined);};
  useLayoutEffect(()=>{
    if (skip && (!active || readOnly || work.current || decision || pinned || seatId!==skip.seat ||
        expectedHeadSeq!==skip.head || skip.draft!==draft || drafts.other)) {
      finishPreview();
      announce("The scene or draft changed. Preview your skip again.");
    }
  },[skip,active,readOnly,work.current,decision,pinned,seatId,expectedHeadSeq,draft,drafts.other]);
  useLayoutEffect(()=>()=>skip?.resolve(),[skip]);
  async function send(input: TurnInput, author: AuthorChannels, accepted: () => void) {
    sendingTurn(true);
    try {
      if (stageMove && table.data) {
        if (!seatId || waiting) throw new StudioError({code:"schema_invalid",message:"Choose the active seat to stage a move."});
        if (input.prefillPrefix || input.attachmentMediaHashes?.length || input.newestInputMode!=="normal" || input.workflowOverride)
          throw new StudioError({code:"schema_invalid",message:"Stage a normal move without attachments, workflow changes or an opening."});
        await client.write("/table-turn/stage",{seatId,roundSeq:table.data.roundSeq,rawInput:input.rawInput,ready:true});
        table.refresh();
        announce("Move ready for this round.");
        return accepted();
      }
      let advanceMs:number|undefined;
      if (input.workflowOverride==="skip") {
        advanceMs=await new Promise<number|undefined>(resolve=>preview({head:expectedHeadSeq,draft,seat:seatId,resolve}));
        if (advanceMs==null) return;
      }
      await work.submit({ path: "/turns/send", turnSeq: latest + 1, rawInput: input.rawInput,
        accepted(receipt) {
          rememberHold(input.holdAtOutline ? receipt.takeId : undefined);
          echo({turnSeq:receipt.turnSeq,takeId:receipt.takeId,author,direct:!!input.directPassThroughSeatId});
          accepted();
        },
        workflowLabel: input.oocMode === "pure_ruling" ? "Answering ruling" :
          input.workflowOverride === "line" ? "Direct line" : input.workflowOverride === "skip" ? "Advancing time" : "Writing scene",
        body: { ...input, advanceMs, expectedHeadSeq, sceneFocalizerActorId: veilOpen && focalizer || undefined } });
    } finally {
      sendingTurn(false);
    }
  }
  async function command(name: string, args: string) {
    if (name === "branch") return host.fork(args, latest);
    if (name === "rehearse") {
      const result = await client.write<{ rehearsalId: string }>("/rehearsals", { label: args, forkTurnSeq: latest });
      props.onNavigate(route(props, "workshop/rehearsal/" + encode(result.rehearsalId)));
    } else if (name === "whisper") {
      const match = /^@(?:"([^"]+)"|([^\s]+))\s+([\s\S]+)$/.exec(args);
      if (!match || !props.onWhisper) throw new StudioError({ code: "schema_invalid", message: "Use /whisper @Name followed by your message." });
      await props.onWhisper(match[1] ?? match[2], match[3]);
      announce("Whisper sent.");
    } else if (name === "roll") {
      const result = await client.write<{ total: number }>("/gm/trial", { notation: args, expectedHeadSeq });
      announce("Roll · " + result.total);
    } else throw Error("Unknown command");
  }
  async function upload(file: File) {
    // The inline binding accepts JSON bodies up to 64 KiB including base64 and metadata.
    const binding = { targetId: mintClientOpId(), targetKind: "chat_attachment", expectedHeadSeq,
      membraneVisibility: seatId ? { allowSeatIds: [seatId] } : {} };
    let body: object;
    if (file.size > 47 * 1024) {
      const form = new FormData();
      for (const [key, value] of Object.entries(binding))
        form.set(key, typeof value === "object" ? JSON.stringify(value) : String(value));
      form.set("file", file);
      body = form;
    } else {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      body = { ...binding, mimeType: file.type, base64 };
    }
    const saved = await client.write<{ mediaSha256: string }>("/media", body);
    await shelf.load("refresh");
    return saved.mediaSha256;
  }
  const closeDock=()=>{props.onCloseAssistant?.();open(false);};
  const showFolio=()=>{props.onCloseAssistant?.();briefing(false);open(true);};
  const folioBody=<QuickDockRead.Provider value={info.dock}><PovFolioDrawer visible={active && folio && !assistant} workspace={worldLink} {...{ worldId,branchId,seatId,owner,book,focalizer,focus,readOnly,info,veilOpen }}
    povStatus={props.povStatus} head={at} embedded={wide} outline={scene?.draft?.outline} client={pov} openClient={client}
    personas={props.personas ?? []} createCharacter={owner ? props.createCharacter : undefined}
    onOpenReceipt={props.onOpenReceipt} onSeatChange={readOnly ? undefined : props.onSeatChange} whispers={props.whispers}
    close={closeDock} onOpenWiki={id=>world("wiki"+(id?"/"+encode(id):""),"folio")} changed={refresh} showReceipt={offer}/></QuickDockRead.Provider>;
  return <section class="play" aria-label="Play" data-voice={voice} data-mode={mode} hidden={!active}>
    {!portal && <ReceiptPortal {...local}/>}
    <div class="play-reader" ref={reader}>
      {active && <SceneStrip {...{client,latest,book,info}} folio={folio && !assistant}
        place={props.place ?? info.place} date={props.storyDate ?? info.storyDate} weather={props.weather ?? info.weather}
        adjust={()=>adjust(true)} open={()=>folio && !assistant ? closeDock() : showFolio()} jump={host.seek}/>}
      <div class="play-status">
        {back && <button class="pill" onClick={()=>{
          position.current=back.prior;remember(undefined);saveAnchor(storageKey+":prior");refresh();
        }}>Jumped to Turn #{back.jump} · ← Back to Turn #{back.prior.seq}</button>}
        {stageMove && !seatId && <span>Choose a seat to stage a move.</span>}
        {waiting && seatId && <span>Waiting for the active seat.</span>}
        {table.error && <ReadStatus label="Table turn" {...table}/>}
        {(!folio || assistant) && props.povStatus}
        {actors.error && <ReadStatus label="Cast" {...actors}/>}
        {portraits.error && <ReadStatus label="Portraits" {...portraits}/>}
        {styles.error && <ReadStatus label="Display Styles" {...styles}/>}

        {pointOfView.error && <ReadStatus label="Point of view" {...pointOfView}/>}
        {session.error && <ReadStatus label="Draft sync" {...session}/>}
        {seat.error && <ReadStatus label="Character control" {...seat}/>}
        {playerQueue.error && <ReadStatus label="Waiting decisions" {...playerQueue}/>}
        {!!store?.error && <ReadStatus label="Live status" error={store.error} refresh={() => void store.refresh()}/>}
        {decision && !!work.stopError && <p role="alert">{explain(work.stopError)}</p>}
        {faulted && <div class="row" data-tone="warn">
          <span>1 background update needs attention</span>
          {owner && veilOpen && <button disabled={action.busy} onClick={() => void action.run(async () => {
            await client.write("/turns/" + latest + "/run-pending-updates", {});
            refresh();
          })}>Run Pending Updates</button>}
        </div>}
        {notice && <div role="status" class="row">{notice}<button aria-label="Dismiss" onClick={() => announce("")}>×</button></div>}
        {action.error && <p role="alert">{explain(action.error)}</p>}
        {!!live?.error && !work.current && !recovery && <ReadStatus label="Turn status" error={live.error} refresh={live.refresh} />}
        {shelf.failure && <ReadStatus label="Chronicle" error={shelf.failure.error}
          refresh={() => void shelf.load(shelf.failure!.seek)} />}
      </div>
      {page ? <ChronicleCanvas rules={styles.data} {...{ host, voice, mode, reading, position, following, storageKey }} turns={page.items} target={target}
        portraits={portraits.data} onSwitchPov={owner && active ? props.onSeatChange : undefined}
        onChangeCastColor={owner && active ? props.onColorTarget : undefined}
        onOpenMind={openMind} povEntityId={props.explicitStepSeatId?.replace(/^(?:character|ensemble|understudy|player):/,"") ?? pointOfView.data?.activePovEntityId ?? undefined}
        onPinToCaseboard={pin=>client.write("/caseboard/pins",pin)}
        live={live && { ...live, parts, recovery, thinking: veilOpen && !work.current ? live.thinking : undefined,
          activeTurn: work.turn ?? (live.activeTurn?.status === "faulted" && recovery ? live.activeTurn : undefined) }}
        sent={sent} stagedMove={staged?.rawInput}
        progress={work.current} restored={!!recovery?.restorableDraft && draft===recovery.restorableDraft} actors={actors.data}
        earlier={shelf.older} later={shelf.newer} load={edge => { if (!shelf.failure) void shelf.load(edge); }}
        onOpenStage={props.onOpenStage} /> : !shelf.failure && <div class="play-loading"><ReadStatus label="Chronicle" refresh={refresh} /></div>}
      {brief && active && veilOpen && <SceneBrief {...{client,head,focus,focalizer}} personas={props.personas ?? []} scene={scene} changed={refresh} close={()=>briefing(false)}/>}
      <div class="play-live-dock">
        {readOnly || !active ? null :
          recovery ? owner || work.localGateway ? <RecoveryCard key={faultKey(recovery)} fault={recovery} client={client}
            home={route(props,"")} showrunner={veilOpen} draft={draft} restore={edit} requestShowrunner={onRequestShowrunner}
            check={() => work.checkStatus(recovery)} recover={body => work.recover(recovery,body)} /> :
            <p role="status">Host's story engine paused — GM notified · Your move is saved</p> :
          pinned && !decision ? <span role="status">Confirming answer…</span> :
          decision ? <NeedsYouNow key={JSON.stringify([decision.itemId,decision.revision,decision.digest])}
            item={decision} count={store?.needsYouNow.length ?? 1} store={store} board={owner ? board : undefined}
            showrunner={veilOpen && owner} onRequestShowrunner={onRequestShowrunner}
            notice={announce} stop={owner && work.current ? () => void work.stop() : undefined} stopping={work.stopping}
            resolve={input => store ? store.resolveNeedsYouNow(decision.itemId,input) :
              client.write<ResolveDecisionReply>("/needs-you-now/"+encode(decision.itemId)+"/resolve",{...input,opId:mintClientOpId()})}
            refresh={() => { if (!store) playerQueue.refresh(); }}/> :
          work.current ? <LiveTurnStage key={work.current.turnSeq} current={work.current} turn={work.turn} owner={owner}
            visible={active} showrunner={veilOpen && owner} {...{board,store}} mind={openMind} jump={jumpLive} sessionId={session.data} notice={announce}
            initiallyArmed={!!heldTake && heldTake===run?.takeId}
            direct={!!sent?.direct && sent.takeId===run?.takeId}
            holdNext={() => {setHold(true);announce("Hold at Outline is on for the next turn.");}}
            stopping={work.stopping} stop={() => void work.stop()} error={work.stopError} /> :
          work.submitting ? <strong data-tone="info">◔ Turn #{work.submitting.turnSeq}
            {veilOpen && owner && " · " + work.submitting.workflowLabel} · Setting the scene</strong> :
          sending && stageMove ? <strong data-tone="info">◔ Staging move…</strong> :
          staging ? <span role="status">Staging Beat {inProgress + 1} of {parts!.length}…</span> :
          stageMove ? <TableChip round={table.data} {...{client,seatId,draft}} owner={veilOpen}
            people={props.personas ?? []} refresh={table.refresh}/> :
          page && <div class="play-dock-line play-settlement">
            {status && <span role="status" data-tone="info">{status}</span>}
            <ChangesTray {...{client,head}} changed={refresh}/>
          </div>}
      </div>
      {skip && active && !readOnly && <SkipPreviewDialog client={client} head={skip.head} realityId={page?.realityId}
        open={veilOpen} finish={finishPreview}/>}
      {!readOnly && <FiveChannelComposer {...{book,stageMove,client,head,drafts,hold,setHold,delegated}} tools={active && page && <>
        {vtt && !stageMove && <TableChip round={table.data} {...{client,seatId,draft}} owner={veilOpen}
          people={props.personas ?? []} refresh={table.refresh}/>}
        {veilOpen && <button onClick={()=>{props.onCloseAssistant?.();open(false);briefing(true);}}>Scene Brief &amp; Your Director's Note</button>}
      </>} value={draft} update={edit} prefill={prefill} clearPrefill={() => prefix(current => current === prefill ? "" : current)} owner={owner}
        seatId={seatId} disabled={!page || host.working || !!decision || !!pinned || !!recovery && recovery.faultKind !== "stopped" || vtt && !table.data || stageMove && (!seatId || waiting) || !!staging && !recovery} send={send} upload={upload} command={command}
        canWhisper={!!props.onWhisper} canRoll={veilOpen}
        snippets={Array.isArray(snippets) ? snippets.filter((s): s is Snippet => typeof s?.id === "string" &&
          typeof s.label === "string" && typeof s.text === "string") : []} />}
      {comfort && !settings.data && <Dialog title="Reading Comfort" close={() => adjust(false)}>
        <ReadStatus label="Reading settings" {...settings} />
      </Dialog>}
      {comfort && settings.data && <ReadingComfort reading={reading} save={save} close={() => adjust(false)} />}
      {active && owner && veilOpen && props.colorTarget && <ColorEditor target={props.colorTarget}
        {...{client,voice,expectedHeadSeq}} close={()=>props.onColorTarget?.()} changed={live?.refresh ?? refresh}/>}
    </div>
    {wide && active && (folio || assistant) && <aside class="play-folio" aria-label="Reading companion">
      <div class="play-dock-tabs">
        <button aria-pressed={!assistant} onClick={showFolio}>{book ? "Scene Roster & Focalizer" : "Story Folio"}</button>
        {props.onOpenAssistant && <button aria-pressed={assistant} onClick={props.onOpenAssistant}>Assistant</button>}
        <button aria-label="Close" onClick={closeDock}>×</button>
      </div>
      <div hidden={assistant} class="play-dock-body">{folio && folioBody}</div>
      <div hidden={!assistant} class="play-dock-body">{(visited || assistant) && props.assistant}</div>
    </aside>}
    {!wide && active && folio && !assistant && folioBody}
  </section>;
}
