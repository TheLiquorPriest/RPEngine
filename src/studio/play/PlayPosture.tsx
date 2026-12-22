// UX §§3.2–3.5, 5, 10–12 and API §§1–5, 10–12. One reader per viewer and branch.
// The shell supplies live parts and navigation. Never open a second transport or replay a write.
import { useContext, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { KeysetPageReply } from "../../kernel/types";
import { ReceiptPortal, Receipts, useReceipts } from "../shell/ReceiptPortal";
import { allPages } from "../library/client";
import { Dialog } from "../components";
import { useMode } from "../tokens";
import { explain, StudioError, words } from "../workshop/http";
import { ReadStatus, useAction, useRead } from "../workshop/state";
import { ChronicleCanvas, compileDisplayStyles, type DisplayStyle } from "./ChronicleCanvas";
import { FiveChannelComposer } from "./FiveChannelComposer";
import { PovFolioDrawer } from "./PovFolioDrawer";
import { ReadingComfort, readComfort, type Settings, type Snippet } from "./ReadingComfort";
import { RecoveryCard, useDesktop, type ActionHost } from "./TurnActions";
import { createHttpPlayClient, encode, route, type PlayPostureProps, type TurnInput } from "./client";
import { LiveTurnStage } from "./LiveTurnStage";
import { faultKey, useLiveTurn } from "./liveTurn";
import { ChangesTray, SceneBrief, SceneStrip, useSceneInfo, TableChip, type Round } from "./SceneTools";
import { restoreAnchor, saveAnchor, useChronicle, type Anchor } from "./window";

interface ReaderProps extends PlayPostureProps {
  postureMode?: PlayPostureProps["defaultPostureMode"];
  asOfTurnSeq?: number;
  jumpFrom?: Anchor;
}

export function PlayPosture(props: ReaderProps) {
  const { worldId, branchId, explicitStepSeatId, principalKind } = props;
  const veilOpen = principalKind === "owner" && props.veilOpen;
  const key = JSON.stringify(["play", worldId, branchId, principalKind, veilOpen, explicitStepSeatId, ...props.asOfTurnSeq == null ? [] : [props.asOfTurnSeq]]);
  return <Reader key={key} {...props} veilOpen={veilOpen} storageKey={key} />;
}

interface Actor { entityId: string; canonicalName: string; speakerColor?: string; portraitSha256?: string }
function Reader(props: ReaderProps & { storageKey: string }) {
  const { worldId, branchId, seatId, principalKind, veilOpen, storageKey, active = true, live } = props;
  const readOnly=!!props.readOnly || props.asOfTurnSeq!=null;
  const owner = principalKind === "owner" && !readOnly;
  const wide=useDesktop();
  const client = useMemo(() => props.client ?? createHttpPlayClient(props), [props.client, seatId]);
  // The journal is a character's view even when the host is running the table with the Veil open.
  const pov = useMemo(() => props.povClient ?? (veilOpen && seatId && !props.client ?
    createHttpPlayClient({ ...props, veilOpen: false }) : client), [client, props.povClient, seatId]);
  const jump=props.jumpTurnSeq ?? Number(new URLSearchParams(location.hash.split("?")[1]).get("turn"));
  const original=useMemo(()=>props.jumpFrom ?? restoreAnchor(storageKey),[storageKey,props.jumpFrom]);
  const anchor=jump>0 ? {seq:jump,offset:0} : original;
  const [back,remember]=useState(()=>{
    const prior=original && original.seq!==jump ? original : restoreAnchor(storageKey+":prior");
    return prior && jump>0 && prior.seq>jump ? {prior,jump} : undefined;
  });
  const position = useRef(anchor);
  const following = useRef(!anchor);
  const shelf = useChronicle(client, props.initialPage, active, position, live?.headSeq, following);
  const { page } = shelf;
  const latest = page?.asOfTurnSeq ?? 0;
  const scene=live?.scene ?? page?.scene;
  const head = page?.headSeq ?? 0;
  const at=props.asOfStateSeq ?? head;
  const localInfo=useSceneInfo(pov,props.sceneInfo || !active || !page ? undefined : at,seatId,
    page?.items.at(-1)?.beats.findLast(b=>b.placeId)?.placeId ?? undefined);
  const info=props.sceneInfo ?? localInfo;
  const [folio, open] = useState(false);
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
  const order=table.data?.turnOrderSeatIds;
  const waiting=table.data?.mode==="turn_order" && order?.[(table.data.roundSeq-1)%order.length]!==seatId;
  useEffect(()=>{ if (assistant) {if (!wide) open(false);briefing(false);} },[assistant,wide]);
  const [comfort, adjust] = useState(false);
  const [draft, edit] = useState("");
  const [prefill, prefix] = useState("");
  const [notice, announce] = useState("");
  const [sending, sendingTurn] = useState(false);
  const portal=useContext(Receipts);
  const local=useReceipts(storageKey);
  const offer=portal ?? local.show;
  const work = useLiveTurn({ client, live, page, latest, load: shelf.load, draft, edit, offer, owner,
    follow() { following.current = true; } });
  const { recovery } = work;
  const [overrides, override] = useState<Settings>({});
  const action = useAction();
  const settings = useRead(async signal => {
    if (!active) return;
    const result = await client.settings.get<{ values: Settings }>("/settings/values", signal);
    return result.values;
  }, [client, active]);
  const values = useMemo(() => ({ ...settings.data, ...overrides }), [settings.data, overrides]);
  const reading = useMemo(() => readComfort(values), [values]);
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
  const actors = useRead(async signal => {
    if (!active || !settings.data || !reading.portraits || !page) return;
    const cut="?asOfStateSeq="+at;
    const [cast, images] = await Promise.all([
      allPages<Actor>(client,"/cast"+cut,signal),
      allPages<{ targetKind: string; targetId: string; mediaSha256: string }>(client,"/media"+cut,signal),
    ]);
    const portraits = new Map(images.filter(m => m.targetKind === "entity_portrait").map(m => [m.targetId, m.mediaSha256]));
    return new Map(cast.map(a => [a.entityId, { ...a, portraitSha256: portraits.get(a.entityId) }]));
  }, [client, active, !!settings.data, reading.portraits, !!page, at]);
  const newest = page?.items.at(-1);
  const phase1 = live?.phaseB1Status ?? (newest?.turnSeq === latest ? newest.phaseB1Status : undefined);
  const phase2 = live?.phaseB2Status ?? (newest?.turnSeq === latest ? newest.phaseB2Status : undefined);
  // The active scene can still point at the last committed turn while the
  // next reply starts. Its first snapshot can also contain that old draft.
  const settled=live?.turnSeq===latest && (!live.working || newest?.turnSeq===latest &&
    live.parts?.length===newest.beats.length && live.parts.every((part,i)=>part.prose===newest.beats[i].proseLiteral));
  const parts=work.current || settled || live?.turnSeq!=null && live.turnSeq<latest ? undefined : live?.parts;
  const inProgress = parts?.findIndex(p => p.status !== "released") ?? -1;
  const staging = inProgress >= 0;
  const status = work.current ? "" : staging && !recovery ? "Staging Beat " + (inProgress + 1) + " of " + parts!.length + "…" :
    phase1 === "pending" ? "Updating world…" : phase2 === "pending" ? "Settling memories…" : "";
  const faulted = phase1 === "faulted" || phase2 === "faulted";
  const refresh = () => { void shelf.load("refresh"); };
  const host: ActionHost = {
    client, head, latest, seatId, open: veilOpen, owner, readOnly, key: storageKey, horizon: page?.contextHorizonTurnSeq ?? 0,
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
    fault: work.fault, submit: work.submit, working: !!work.current || !!work.submitting || sending,
  };
  async function save(values: Settings) {
    if (owner) await client.settings.write("/settings/values", { scope: "global", values }, undefined, "PUT");
    override(old => ({ ...old, ...values }));
  }
  async function send(input: TurnInput, accepted: () => void) {
    sendingTurn(true);
    try {
      if (stageMove && table.data) {
        if (!seatId || waiting) throw new StudioError({code:"schema_invalid",message:"Choose the active seat to stage a move."});
        if (input.prefillPrefix || input.attachmentMediaHashes?.length || input.newestInputMode!=="normal" || input.workflowOverride)
          throw new StudioError({code:"schema_invalid",message:"Stage a normal move without attachments, workflow changes or an opening."});
        await client.write("/table-turn/stage",{seatId,roundSeq:table.data.roundSeq,rawInput:input.rawInput,ready:true});
        table.refresh();announce("Move ready for this round.");return accepted();
      }
      await work.submit({ path: "/turns/send", turnSeq: latest + 1, rawInput: input.rawInput, accepted,
        workflowLabel: input.oocMode === "pure_ruling" ? "Answering ruling" : input.workflowOverride === "line" ? "Direct line" : "Writing scene",
        body: { ...input, expectedHeadSeq: head, sceneFocalizerActorId: veilOpen && focalizer || undefined } });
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
      const result = await client.write<{ total: number }>("/gm/trial", { notation: args, expectedHeadSeq: head });
      announce("Roll · " + result.total);
    } else throw Error("Unknown command");
  }
  async function upload(file: File) {
    // The inline binding accepts JSON bodies up to 64 KiB including base64 and metadata.
    const binding = { targetId: crypto.randomUUID(), targetKind: "chat_attachment", expectedHeadSeq: head,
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
  const folioBody=<PovFolioDrawer {...{ worldId,branchId,seatId,owner,book,focalizer,focus,readOnly,info,veilOpen }}
    head={at} embedded={wide} outline={scene?.draft?.outline} client={pov} openClient={client}
    personas={props.personas ?? []} createCharacter={owner ? props.createCharacter : undefined}
    onOpenReceipt={props.onOpenReceipt} onSeatChange={readOnly ? undefined : props.onSeatChange} whispers={props.whispers}
    close={closeDock} onOpenWiki={props.onOpenWiki} changed={refresh} showReceipt={offer}/>;
  return <section class="play" aria-label="Play" data-voice={voice} data-mode={mode} hidden={!active}>
    {!portal && <ReceiptPortal {...local}/>}
    <div class="play-reader">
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
        {actors.error && <ReadStatus label="Portraits" {...actors}/>}
        {styles.error && <ReadStatus label="Display Styles" {...styles}/>}

        {status && <span role="status" class="pill">{status}</span>}
        {faulted && <div class="row" data-tone="warn">
          <span>1 background update needs attention</span>
          {owner && <button disabled={action.busy} onClick={() => void action.run(async () => {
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
      {page ? <ChronicleCanvas rules={styles.data} {...{ host, voice, mode, reading, position, following, storageKey }} turns={page.items} target={shelf.target}
        live={live && { ...live, parts, recovery, thinking: veilOpen && !work.current ? live.thinking : undefined,
          activeTurn: work.turn ?? (live.activeTurn?.status === "faulted" && recovery ? live.activeTurn : undefined) }}
        progress={work.current} restored={!!recovery?.restorableDraft && draft===recovery.restorableDraft} actors={actors.data}
        earlier={shelf.older} later={shelf.newer} load={edge => { if (!shelf.failure) void shelf.load(edge); }}
        onOpenStage={props.onOpenStage} /> : !shelf.failure && <div class="play-loading"><ReadStatus label="Chronicle" refresh={refresh} /></div>}
      {brief && active && veilOpen && <SceneBrief {...{client,head,focus,focalizer}} personas={props.personas ?? []} scene={scene} changed={refresh} close={()=>briefing(false)}/>}
      <div class="play-live-dock">
        {!readOnly && work.current ? <LiveTurnStage key={work.current.turnSeq} current={work.current} turn={work.turn} owner={owner}
          visible={active} showrunner={veilOpen && owner} stage={route(props,"stage/campfire")}
          stopping={work.stopping} stop={() => void work.stop()} error={work.stopError} /> :
          !readOnly && recovery && (owner || work.localGateway) ? <RecoveryCard key={faultKey(recovery)} fault={recovery} client={client}
            home={route(props,"")} showrunner={veilOpen} draft={draft} restore={edit}
            check={() => work.checkStatus(recovery)} recover={body => work.recover(recovery,body)} /> :
          work.submitting ? <strong data-tone="info">◔ Turn #{work.submitting.turnSeq}
            {veilOpen && owner && " · " + work.submitting.workflowLabel} · Setting the scene</strong> :
          sending && stageMove ? <strong data-tone="info">◔ Staging move…</strong> : null}
      </div>
      {!readOnly && <FiveChannelComposer {...{book,stageMove}} tools={active && page && <>
        {vtt && <TableChip round={table.data} {...{client,seatId,draft}} owner={veilOpen}
          people={props.personas ?? []} refresh={table.refresh}/>}
        <ChangesTray {...{client,head}} changed={refresh}/>
        {veilOpen && <button onClick={()=>{props.onCloseAssistant?.();open(false);briefing(true);}}>Scene Brief &amp; Director’s Note</button>}
      </>} value={draft} update={edit} prefill={prefill} clearPrefill={() => prefix(current => current === prefill ? "" : current)} owner={owner}
        seatId={seatId} disabled={!page || host.working || vtt && !table.data || stageMove && (!seatId || waiting) || !!staging && !recovery} send={send} upload={upload} command={command}
        canWhisper={!!props.onWhisper} canRoll={veilOpen}
        snippets={Array.isArray(snippets) ? snippets.filter((s): s is Snippet => typeof s?.id === "string" &&
          typeof s.label === "string" && typeof s.text === "string") : []} />}
      {comfort && !settings.data && <Dialog title="Reading Comfort" close={() => adjust(false)}>
        <ReadStatus label="Reading settings" {...settings} />
      </Dialog>}
      {comfort && settings.data && <ReadingComfort reading={reading} save={save} close={() => adjust(false)} />}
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
