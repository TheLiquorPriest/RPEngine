// CORE §§5.2, 6.2–3, API ch. 3. Keep private intent separate from speech and visible action.
import { kernelValidators, type FiveChannelInput, type NewestInputMode } from "../../kernel/types";

export type OocMode = "turn_direction" | "pure_ruling";
import type { DiegeticArtifact } from "../../kernel/prose";
export { extractProseArtifactsAndSpeakers, type DiegeticArtifact, type ArtifactSpec, sanitizeProseAndExtractSpeakers, type CastSpeaker, type SpeakerSpan } from "../../kernel/prose";

export function parseFiveChannelInput(rawInput = "", explicitChannels: FiveChannelInput = {},
  oocMode?: OocMode, newestInputMode: NewestInputMode = "normal") {
  if (!kernelValidators.fiveChannelInput.check(explicitChannels) || !kernelValidators.newestInputMode.check(newestInputMode) ||
    oocMode !== undefined && oocMode !== "turn_direction" && oocMode !== "pure_ruling")
    throw new TypeError("Invalid channel input");
  const pieces: { key: keyof FiveChannelInput; text: string; literal: string; start: number }[] = [];
  const add = (key: keyof FiveChannelInput, text: string, offset: number, literal = text) => {
    const value = text.trim();
    if (value) pieces.push({ key, text: value, literal: literal.trim(), start: offset + text.length - text.trimStart().length });
  };
  // An unfinished private marker owns the rest of the input, including any quoted speech.
  const token = /\(\(\(\s*OOC\s*(?::\s*)?([\s\S]*?)(?:\)\)\)|$)|\*\*([\s\S]*?)(?:\*\*|$)|\[([^\]]*)(?:\]|$)|"((?:\\.|[^"\\])*)"|“([^”]*)”/gi;
  let last = 0;
  for (const match of rawInput.matchAll(token)) {
    add("action", rawInput.slice(last, match.index), last);
    const [, ooc, thought, craft, said, curly] = match;
    add(ooc != null ? "ooc" : thought != null ? "thought" : craft != null ? "proseGuidance" : "speech",
      ooc ?? thought ?? craft ?? said ?? curly, match.index + 1, match[0]);
    last = match.index + match[0].length;
  }
  add("action", rawInput.slice(last), last);
  const channels: FiveChannelInput = Object.freeze({
    ...Object.fromEntries([...new Set(pieces.map(p => p.key))].map(k =>
      [k, pieces.filter(p => p.key === k).map(p => p.text).join("\n")])),
    ...explicitChannels,
  });
  const hasOoc = !!channels.ooc || /^\s*\(\(\(\s*OOC\s*\)\)\)\s*$/i.test(rawInput);
  const pure = oocMode === "pure_ruling" || (!oocMode && hasOoc && !channels.thought &&
    !channels.speech && !channels.action && !channels.proseGuidance);
  // Source ranges refer to sanitized input. channelStart accounts for trimmed delimiters
  // and the newline joining repeated channel pieces. Never infer offsets by looking up text.
  const visibleRanges: { key: "speech" | "action"; start: number; end: number; channelStart: number }[] = [];
  const offsets = { speech: 0, action: 0 };
  const contact: string[] = [];
  const used = new Set<string>();
  for (const piece of [...pieces, { key: "speech" }, { key: "action" }] as const) {
    const { key } = piece;
    if (key !== "speech" && key !== "action") continue;
    const value = explicitChannels[key];
    if (value === undefined) {
      if ("literal" in piece) {
        contact.push(piece.literal);
        if (!pure && newestInputMode === "normal") visibleRanges.push({
          key, start: piece.start, end: piece.start + piece.text.length, channelStart: offsets[key],
        });
        offsets[key] += piece.text.length + 1;
      }
    } else if (value && !used.has(key)) {
      contact.push(key === "speech" ? `"${value}"` : value);
      used.add(key);
    }
  }
  return Object.freeze({
    channels, newestInputMode, visibleRanges,
    thought: channels.thought ? Object.freeze({ text: channels.thought, firewalledToPov: true as const }) : undefined,
    oocMode: pure ? "pure_ruling" as const : channels.ooc ? "turn_direction" as const : undefined,
    diegeticText: pure || newestInputMode !== "normal" ? "" : contact.join(" "),
    directive: newestInputMode === "directive" ? contact.join(" ") : undefined,
  });
}

export type ParsedInput = ReturnType<typeof parseFiveChannelInput>;

export function inputForSeat(parsed: ParsedInput, role: import("../../kernel/types").SeatRole, alignedPov = false) {
  const { thought, proseGuidance, ooc } = parsed.channels;
  const writer = ["Author", "Narrator", "Editor"].includes(role);
  const pov = alignedPov && ["Principal Character", "Understudy", "Narrator", "Ensemble"].includes(role);
  return { story: parsed.diegeticText, ...(writer && { proseGuidance }),
    ...(["Author", "Stage Director"].includes(role) && { ooc, directive: parsed.directive }), ...(pov && { thought }) };
}

// CORE §6.2. Only the writer can introduce an interiority delimiter. Preserve
// literal player brackets in Markdown without creating a second parsing pass.
export function literalBrackets(text: string) {
  return text.replaceAll("[[", "&#91;&#91;").replaceAll("]]", "&#93;&#93;");
}

type Thought = { seatId: string; text: string };
type Piece = { start: number; end: number; seatId?: string };
function scanThoughts(prose: string, validSeatIds?: ReadonlySet<string>) {
  const thoughts: Thought[] = [], pieces: Piece[] = [];
  let malformed = false, start = 0, seatId: string | undefined, depth = 0;
  let at = prose.indexOf("[[");
  // Each branch consumes the candidate it looked at. A broken or nested
  // opener owns its entire subtree, including any unterminated suffix.
  while (at >= 0) {
    const head = prose.slice(at, at + 10).toLowerCase();
    if (head.startsWith("[[thought")) {
      if (!depth && start < at) pieces.push({ start, end: at });
      if (depth++ || !prose.startsWith("[[thought:",at)) malformed = true;
      const idStart = at + 10;
      let end = idStart;
      while (end < prose.length && end - idStart < 128) {
        const n = prose.charCodeAt(end);
        if (!(n >= 65 && n <= 90 || n >= 97 && n <= 122 || n >= 48 && n <= 57 ||
          n === 45 || n === 46 || n === 58 || n === 64 || n === 95)) break;
        end++;
      }
      const id = prose.slice(idStart,end);
      const ok = depth === 1 && prose.startsWith("[[thought:",at) && id.length > 0 &&
        prose.startsWith("]]",end) && (!validSeatIds || validSeatIds.has(id));
      if (!ok) malformed = true;
      seatId = ok ? id : undefined;
      start = ok ? end + 2 : at + 9;
      at = start;
    } else if (head === "[[/thought") {
      if (!prose.startsWith("[[/thought]]", at)) {
        if (!depth && start < at) pieces.push({ start,end:at });
        malformed = true;
        depth = 1;
        break;
      }
      if (!depth) {
        malformed = true;
        if (start < at) pieces.push({ start,end:at });
      } else if (--depth === 0 && seatId) {
        thoughts.push({ seatId,text:prose.slice(start,at) });
        pieces.push({ start,end:at,seatId });
      }
      start = at = at + 12;
    } else at++;
    at = prose.indexOf("[[",at);
  }
  if (depth) malformed = true;
  else if (start < prose.length) pieces.push({ start,end:prose.length });
  const renderForViewer = (viewerSeatId?: string, veilOpen = false) => {
    let value = "";
    for (const p of pieces) if (!p.seatId || veilOpen || p.seatId === viewerSeatId)
      value += prose.slice(p.start,p.end);
    return value;
  };
  return { publicProse:renderForViewer(), thoughts, malformed, renderForViewer, pieces };
}
export function extractAndStripThoughtSpans(prose: string, validSeatIds?: ReadonlySet<string>) {
  const { publicProse, thoughts, malformed, renderForViewer } = scanThoughts(prose,validSeatIds);
  return { publicProse, thoughts, malformed, renderForViewer };
}

// Map speaker ranges from the immutable literal onto the same visible slices
// as the returned text. Never reveal hidden offsets or attribute thoughts.
export function projectProse(prose:string, spans:readonly import("../../kernel/prose").SpeakerSpan[],
  seat?:string, open=false, artifacts:readonly DiegeticArtifact[]=[],povEntityId?:string) {
  const view = scanThoughts(prose);
  const speakerSpans: import("../../kernel/prose").SpeakerSpan[] = [];
  let cursor=0,offset=0;
  for (const p of view.pieces) {
    if (p.seatId && !open && seat!==p.seatId) continue;
    if (!p.seatId) {
      while (cursor<spans.length && spans[cursor].end<=p.start) cursor++;
      for (let i=cursor;i<spans.length && spans[i].start<p.end;i++) {
        const s=spans[i],start=Math.max(p.start,s.start),end=Math.min(p.end,s.end);
        if (end>start) speakerSpans.push({...s,start:offset+start-p.start,end:offset+end-p.start});
      }
    }
    offset+=p.end-p.start;
  }
  const visible:DiegeticArtifact[]=[];
  const viewer=(povEntityId ?? seat)?.replace(/^(?:character|ensemble|understudy|player):/,"");
  let i=0,base=0;
  for (const a of artifacts) {
    if (!open && (!viewer || !a.participants.visibleToEntityIds.includes(viewer))) continue;
    while (i<view.pieces.length && view.pieces[i].end<a.offset) {
      const p=view.pieces[i++];
      if (!p.seatId || open || p.seatId===seat) base+=p.end-p.start;
    }
    const p=view.pieces[i];
    if (p && (a.offset<p.start || p.seatId && !open && seat!==p.seatId) || !p && a.offset!==prose.length) continue;
    visible.push({...a,offset:base+(p ? a.offset-p.start : 0),participants:open ? a.participants :
      {medium:a.participants.medium,visibleToEntityIds:[viewer!],recipientEntityIds:[]}});
  }
  return {proseLiteral:view.renderForViewer(seat,open),speakerSpans,artifacts:visible};
}
