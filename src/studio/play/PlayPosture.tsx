// UX §§3.2–3.5, 5, 10–12 and API §§1–5, 10–12. One reader per viewer and branch.
// The shell supplies live parts and navigation. Never open a second transport or replay a write.
import { useMemo, useRef, useState } from "preact/hooks";
import type { KeysetPageReply } from "../../kernel/types";
import { Dialog, type Receipt } from "../components";
import { useMode } from "../tokens";
import { explain, StudioError, words } from "../workshop/http";
import { ReadStatus, useAction, useRead, useRevision } from "../workshop/state";
import { ChronicleCanvas } from "./ChronicleCanvas";
import { FiveChannelComposer } from "./FiveChannelComposer";
import { PovFolioDrawer } from "./PovFolioDrawer";
import { ReadingComfort, readComfort, type Settings, type Snippet } from "./ReadingComfort";
import { RecoveryCard, type ActionHost } from "./TurnActions";
import { createHttpPlayClient, encode, route, type PlayPostureProps, type Recovery, type TurnInput } from "./client";
import { restoreAnchor, useChronicle } from "./window";

export function PlayPosture(props: PlayPostureProps) {
  const { worldId, branchId, seatId, principalKind } = props;
  const veilOpen = principalKind === "owner" && props.veilOpen;
  const key = JSON.stringify(["play", worldId, branchId, principalKind, seatId, veilOpen]);
  const version = useRevision(props.client);
  const povVersion = useRevision(props.povClient);
  return <Reader key={key + version + "/" + povVersion} {...props} veilOpen={veilOpen} storageKey={key} />;
}

interface Actor { entityId: string; canonicalName: string; speakerColor?: string; portraitSha256?: string }
function Reader(props: PlayPostureProps & { storageKey: string }) {
  const { worldId, branchId, seatId, principalKind, veilOpen, storageKey, active = true, live } = props;
  const owner = principalKind === "owner";
  const client = useMemo(() => props.client ?? createHttpPlayClient(props), [props.client]);
  // The journal is a character's view even when the host is running the table with the Veil open.
  const pov = useMemo(() => props.povClient ?? (veilOpen && seatId && !props.client ?
    createHttpPlayClient({ ...props, veilOpen: false }) : client), [client, props.povClient]);
  const anchor = useMemo(() => restoreAnchor(storageKey), [storageKey]);
  const position = useRef(anchor);
  const shelf = useChronicle(client, props.initialPage, active, position, live?.headSeq);
  const { page } = shelf;
  const latest = page?.asOfTurnSeq ?? 0;
  const head = page?.headSeq ?? 0;
  const [folio, open] = useState(false);
  const [comfort, adjust] = useState(false);
  const [draft, edit] = useState("");
  const [prefill, prefix] = useState("");
  const [notice, announce] = useState("");
  const [sending, sendingTurn] = useState(false);
  const [receipt, offer] = useState<Receipt>();
  const [problem, pause] = useState<Recovery>();
  const [recovered, resolve] = useState<string>();
  const [overrides, override] = useState<Settings>({});
  const action = useAction();
  const settings = useRead(async signal => {
    if (!active) return;
    const result = await client.settings.get<{ values: Settings }>("/settings/values", signal);
    return result.values;
  }, [client, active]);
  const values = useMemo(() => ({ ...settings.data, ...overrides }), [settings.data, overrides]);
  const reading = useMemo(() => readComfort(values), [values]);
  const snippets = values["ui.composerSnippets"];
  const system = useMode();
  const mode = reading.mode === "world" ? props.mode ?? "light" : reading.mode === "system" ? system : reading.mode;
  const voice = props.surfaceVoice ?? "parchment";
  const actors = useRead(async signal => {
    if (!active || !settings.data || !reading.portraits) return;
    const [cast, images] = await Promise.all([
      client.get<KeysetPageReply<Actor>>("/cast?limit=100", signal),
      client.get<KeysetPageReply<{ targetKind: string; targetId: string; mediaSha256: string }>>("/media?limit=100", signal),
    ]);
    const portraits = new Map(images.items.filter(m => m.targetKind === "entity_portrait").map(m => [m.targetId, m.mediaSha256]));
    return new Map(cast.items.map(a => [a.entityId, { ...a, portraitSha256: portraits.get(a.entityId) }]));
  }, [client, active, !!settings.data, reading.portraits]);
  const recovery = problem ?? (live?.recovery?.artifactId === recovered ? undefined : live?.recovery);
  const newest = page?.items.at(-1);
  const phase1 = live?.phaseB1Status ?? (newest?.turnSeq === latest ? newest.phaseB1Status : undefined);
  const phase2 = live?.phaseB2Status ?? (newest?.turnSeq === latest ? newest.phaseB2Status : undefined);
  const parts = live?.turnSeq !== undefined && live.turnSeq <= latest ? undefined : live?.parts;
  const inProgress = parts?.findIndex(p => p.status !== "released") ?? -1;
  const staging = inProgress >= 0;
  const status = staging && !recovery ? "Staging Beat " + (inProgress + 1) + " of " + parts!.length + "…" : phase1 === "pending" ? "Updating world…" :
    phase2 === "pending" ? "Settling memories…" : sending ? "Sending…" : "";
  const faulted = phase1 === "faulted" || phase2 === "faulted";
  function fault(error: unknown) {
    if (!(error instanceof StudioError)) return;
    const { details, code } = error.error;
    if (typeof details?.artifactId === "string" && typeof details.turnSeq === "number") {
      pause({ artifactId: details.artifactId, turnSeq: details.turnSeq, cause: error.message,
        refused: code === "provider_policy_refusal",
        preservedRequestId: typeof details.preservedRequestId === "string" ? details.preservedRequestId : undefined,
        fallbackConnectionId: typeof details.fallbackConnectionId === "string" ? details.fallbackConnectionId : undefined,
        fallbackAvailable: details.fallbackAvailable !== false });
    }
  }
  const refresh = () => { void shelf.load("refresh"); };
  const host: ActionHost = {
    client, head, latest, seatId, open: veilOpen, owner, key: storageKey, horizon: page?.contextHorizonTurnSeq ?? 0,
    bookmark(turn) {
      void action.run(async () => {
        await client.write("/turns/" + turn.turnSeq + "/bookmark", { bookmarked: !turn.bookmarked }, undefined, "PUT");
        announce(turn.bookmarked ? "Bookmark removed." : "Turn bookmarked.");
        refresh();
      });
    },
    seek(seq) { void shelf.load(seq); },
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
    fault,
  };
  async function save(values: Settings) {
    await client.settings.write("/settings/values", { scope: "global", values }, undefined, "PUT");
    override(old => ({ ...old, ...values }));
  }
  async function send(input: TurnInput) {
    sendingTurn(true);
    try {
      await client.write("/turns/send", { ...input, expectedHeadSeq: head });
      prefix("");
      pause(undefined);
      void shelf.load("latest");
    } catch (error) {
      fault(error);
      throw error;
    } finally {
      sendingTurn(false);
    }
  }
  async function command(name: string, args: string) {
    if (name === "branch") return host.fork(args, head);
    if (name === "rehearse") {
      const result = await client.write<{ rehearsalId: string }>("/rehearsals", { label: args, forkTurnSeq: head });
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
  return <section class="play" aria-label="Play" data-voice={voice} data-mode={mode} hidden={!active}>
    <div class="play-reader">
      <div class="play-tools row">
        <button aria-label="Reading Comfort" onClick={() => adjust(true)}>Aa</button>
        <button aria-expanded={folio} onClick={() => open(!folio)}>Story Folio</button>
      </div>
      <div class="play-notices">
        {status && <span role="status" class="pill">{status}</span>}
        {faulted && <div class="row" data-tone="warn">
          <span>1 background update needs attention</span>
          {owner && <button disabled={action.busy} onClick={() => void action.run(async () => {
            await client.write("/turns/" + latest + "/run-pending-updates", {});
            refresh();
          })}>Run Pending Updates</button>}
        </div>}
        {notice && <div role="status" class="row">{notice}<button aria-label="Dismiss" onClick={() => announce("")}>×</button></div>}
        {receipt && <div class="row"><span role="status">{receipt.summary}</span>
          <button disabled={action.busy} onClick={() => void action.run(async () => {
            await receipt.undo(); offer(undefined);
          })}>{receipt.undoLabel ?? "Undo"}</button>
          <button aria-label="Dismiss receipt" onClick={() => offer(undefined)}>×</button></div>}
        {action.error && <p role="alert">{explain(action.error)}</p>}
        {shelf.failure && <ReadStatus label="Chronicle" error={shelf.failure.error}
          refresh={() => void shelf.load(shelf.failure!.seek)} />}
        {owner && recovery && <RecoveryCard key={recovery.artifactId} fault={recovery} client={client}
          recovered={() => { resolve(recovery.artifactId); pause(undefined); void shelf.load("latest"); }} />}
      </div>
      {page ? <ChronicleCanvas {...{ host, voice, mode, reading, position, storageKey }} turns={page.items} target={shelf.target}
        live={live && { ...live, parts, thinking: veilOpen ? live.thinking : undefined }} actors={actors.data}
        earlier={shelf.older} later={shelf.newer} load={edge => { if (!shelf.failure) void shelf.load(edge); }}
        onOpenStage={props.onOpenStage} /> : !shelf.failure && <div class="play-loading"><ReadStatus label="Chronicle" refresh={refresh} /></div>}
      <FiveChannelComposer value={draft} update={edit} prefill={prefill} clearPrefill={() => prefix("")} owner={owner}
        seatId={seatId} disabled={!page || !!staging && !recovery} send={send} upload={upload} command={command}
        canWhisper={!!props.onWhisper} canRoll={veilOpen}
        snippets={Array.isArray(snippets) ? snippets.filter((s): s is Snippet => typeof s?.id === "string" &&
          typeof s.label === "string" && typeof s.text === "string") : []} />
      {comfort && !settings.data && <Dialog title="Reading Comfort" close={() => adjust(false)}>
        <ReadStatus label="Reading settings" {...settings} />
      </Dialog>}
      {comfort && settings.data && <ReadingComfort reading={reading} save={save} close={() => adjust(false)} />}
    </div>
    {folio && active && <PovFolioDrawer {...{ head, seatId, owner }} client={pov} personas={props.personas ?? []}
      onOpenReceipt={props.onOpenReceipt} veilOpen={veilOpen && pov === client} onSeatChange={props.onSeatChange} whispers={props.whispers} close={() => open(false)}
      onOpenWiki={props.onOpenWiki} changed={refresh} showReceipt={offer} />}
  </section>;
}
