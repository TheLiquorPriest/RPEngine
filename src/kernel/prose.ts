// CORE §§6.3, 13.1. Live turns and imported Chronicle beats share literal
// Markdown, hidden-subtree handling and UTF-16 speaker offsets.
import { flightLog } from "./log";
import type { KernelEntity } from "./types";

export type CastSpeaker = Pick<KernelEntity, "entityId" | "canonicalName" | "humanHandle" | "speakerColor">;
export type SpeakerSpan = Readonly<{ start: number; end: number; speakerEntityId: string; speakerColor?: string; source?:"tag"|"clause"|"alternation"|"sole" }>;

// CORE §15.4. Fences are literal data. Only the host chooses the renderer,
// identity and anchor. No payload field becomes an element, style or URL.
export const ARTIFACT_ARCHETYPES=["MessageThread","PaperDocument","ReceiptLedger","BroadcastClip","TransmissionLog","CaseExhibit"] as const;
export interface ArtifactSpec {
  archetype:typeof ARTIFACT_ARCHETYPES[number];
  title:string;
  participants:{senderEntityId?:string;recipientEntityIds:string[];visibleToEntityIds:string[];channelId?:string;medium:string};
  payload:Record<string,unknown>;
}
export interface DiegeticArtifact extends ArtifactSpec {
  artifactId:string;packId:string;artifactKind:string;offset:number;
}
type Node = { text: string; speaker?: CastSpeaker; artifact?:DiegeticArtifact };

function parseFence(header:string,body:string):DiegeticArtifact {
  const parts=/^([a-z][\w-]*):([a-z][\w-]*)$/i.exec(header);
  const bad=():never=>{throw Object.assign(new TypeError("Invalid artifact declaration"),{code:"invalid_artifact"});};
  if (!parts) return bad();
  let spec:ArtifactSpec;
  try {spec=JSON.parse(body);} catch {return bad();}
  const string=(s:unknown)=>typeof s==="string" && !!s.trim();
  const ids=(v:unknown)=>Array.isArray(v) && v.every(string);
  const p=spec?.participants;
  if (!ARTIFACT_ARCHETYPES.includes(spec?.archetype) || !string(spec.title) || !p || !string(p.medium) ||
    !ids(p.recipientEntityIds) || !ids(p.visibleToEntityIds) || p.senderEntityId!==undefined && !string(p.senderEntityId) ||
    p.channelId!==undefined && !string(p.channelId) || !spec.payload || Array.isArray(spec.payload) || typeof spec.payload!=="object") return bad();
  const walk=(v:unknown,depth:number)=>{
    if (depth>24 || typeof v==="string" && /<\s*[!/?a-z]|\[\[\/?thought|javascript\s*:/i.test(v)) bad();
    if (v && typeof v==="object") for (const [key,child] of Object.entries(v)) {
      if (/^(?:__proto__|constructor|prototype|style|html|css|on\w+)$/i.test(key)) bad();
      walk(child,depth+1);
    }
  };
  walk(spec,0);
  return {artifactId:crypto.randomUUID(),packId:parts[1],artifactKind:parts[2],offset:0,archetype:spec.archetype,
    title:spec.title,participants:{medium:p.medium,recipientEntityIds:[...new Set(p.recipientEntityIds)],
      visibleToEntityIds:[...new Set(p.visibleToEntityIds)],...(p.senderEntityId && {senderEntityId:p.senderEntityId}),
      ...(p.channelId && {channelId:p.channelId})},payload:spec.payload};
}
const hiddenTags = ["thinking", "think", "internal", "analysis", "reasoning", "script", "style"];

// Index only the forms this beat uses. A key shared by several cast members
// cannot identify a speaker.
function speakerLookup(cast: readonly CastSpeaker[], keys: (s: CastSpeaker) => (string | undefined)[]) {
  let index: Map<string, CastSpeaker | undefined> | undefined;
  let longest = 0;
  return (key: string) => {
    if (!index) {
      index = new Map();
      for (const speaker of cast) {
        for (const k of new Set(keys(speaker))) {
          if (!k) continue;
          longest = Math.max(longest, k.length);
          index.set(k, index.has(k) ? undefined : speaker);
        }
      }
    }
    // Never hash an entire growing line for each additional quotation.
    return key.length <= longest ? index.get(key) : undefined;
  };
}

// Flat text leaves inherit the nearest recognized speaker. Suppressed subtrees
// never contribute offsets. Treat malformed private wrappers as private to EOF.
function proseNodes(raw: string, cast: readonly CastSpeaker[], recover: boolean) {
  const nodes: Node[] = [];
  const stack: { name: string; hidden: boolean; speaker?: CastSpeaker }[] = [];
  const byId = speakerLookup(cast, s => [s.entityId, s.canonicalName, s.humanHandle]);
  const byColor = speakerLookup(cast, s => [s.speakerColor?.toLowerCase()]);
  const append = (text: string) => {
    const parent = stack.at(-1);
    if (text && !parent?.hidden) nodes.push({ text, speaker: parent?.speaker });
  };
  // Scan each candidate once. A quote never hides a tag boundary, and an
  // unfinished value stops on its own line.
  const head = /\x60{3}artifact:|<\s*(?:(\/)\s*)?([a-z][\w:.-]*)\b/gi;
  let offset = 0, splitAt = -1;
  for (let m; (m = head.exec(raw));) {
    if (!m[2]) {
      if (recover) continue; // An import must preserve its only stored copy.
      const end=raw.indexOf("`".repeat(3),head.lastIndex);
      if (end<0) throw Object.assign(new TypeError("Invalid unfinished artifact"),{code:"invalid_artifact"});
      append(raw.slice(offset,m.index));
      if (!stack.at(-1)?.hidden) {
        const fence=raw.slice(head.lastIndex,end).trim(),split=fence.search(/[\s{]/);
        nodes.push({text:"",artifact:parseFence(fence.slice(0,split),fence.slice(split).trim())});
      }
      offset=head.lastIndex=end+3;
      continue;
    }
    const name = m[2].toLowerCase();
    const start = head.lastIndex;
    let end = start, quote = "";
    for (; end < raw.length; end++) {
      const c = raw[end];
      if (c === "<" || c === ">" || (quote && (c === "\r" || c === "\n"))) break;
      if (c === quote) quote = "";
      else if (!quote && (c === '"' || c === "'")) quote = c;
    }
    head.lastIndex = end;
    const parent = stack.at(-1);
    const privateTag = hiddenTags.includes(name);
    // An embedded hidden opener can suppress the rest of a split name
    // before the flattened-text check sees it (e.g. <scr<script>ipt>).
    if (privateTag && !parent?.hidden && !recover && (m.index === splitAt || raw[m.index - 1] === "<"))
      throw new TypeError("Unsafe prose markup");
    if (raw[end] !== ">") {
      if (raw[end] === "<" && start === end && ("font".startsWith(name) || hiddenTags.some(t => t.startsWith(name))))
        splitAt = end;
      if (name==="s" && end===raw.length && !recover) {
        append(raw.slice(offset,m.index));
        offset=end;
        break;
      }
      if (!privateTag && (name !== "font" || raw[end] === "<")) continue;
      append(raw.slice(offset, m.index));
      offset = end;
      if (privateTag && !m[1]) stack.push({ name, hidden: true });
      continue;
    }
    append(raw.slice(offset, m.index));
    offset = head.lastIndex = end + 1;
    if (m[1]) {
      if (parent?.name === name) stack.pop();
      continue;
    }
    if (name === "br") append("\n");
    const attrs = raw.slice(start, end);
    if ((!quote && attrs.trimEnd().endsWith("/")) || ["br", "hr", "img"].includes(name)) continue;
    if (parent?.hidden || privateTag) {
      stack.push({ name, hidden: true });
      continue;
    }
    const id = (name==="s" && /\bby\s*=\s*["\']([^"\'\r\n]+)["\']/i.exec(attrs)?.[1]) || /\b(?:speaker(?:EntityId)?|entity[_-]?id|id|name)\s*=\s*["']([^"'\r\n]+)["']/i.exec(attrs)?.[1];
    const color = name === "font" && /\bcolor\s*=\s*["']?(#[a-f\d]{3,8})/i.exec(attrs)?.[1];
    const speaker = id ? byId(id) : color ? byColor(color.toLowerCase()) : undefined;
    stack.push({ name, hidden: false, speaker: speaker ?? parent?.speaker });
  }
  append(raw.slice(offset));
  return nodes;
}

// Match the first complete straight or curly quotation. After a failed search
// for a closer, only the other quote style can still match in that region.
function* dialogue(text: string) {
  let straightFrom = 0, curlyPossible = true;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "“" && curlyPossible) {
      const close = text.indexOf("”", i + 1);
      if (close < 0) { curlyPossible = false; continue; }
      if (close > i + 1) yield { start: i, end: close + 1 };
      i = close;
    } else if (text[i] === '"' && i >= straightFrom) {
      let close = i + 1;
      for (; close < text.length && text[close] !== '"'; close++) {
        if (text[close] === "\\") {
          close++;
          if (/[\n\r\u2028\u2029]/.test(text[close])) break;
        }
      }
      if (text[close] !== '"') { straightFrom = close; continue; }
      yield { start: i, end: close + 1 };
      i = close;
    }
  }
}

export function sanitizeProseAndExtractSpeakers(rawProse: string, castSpeakers: readonly CastSpeaker[]=[],
  inferSoleSpeaker = true, { recoverMalformedMarkup = false }: { recoverMalformedMarkup?: boolean } = {}) {
  const nodes = proseNodes(rawProse, castSpeakers, recoverMalformedMarkup);
  // Check across leaf boundaries. Replacing only the opener in old messages
  // neither joins fragments into new tags nor shifts any UTF-16 offsets.
  const unsafe = /<(?=\s*(?:\/\s*)?(?:font|thinking|think|internal|analysis|reasoning|script|style)\b)/gi;
  const proseLiteral = nodes.map(n => n.text).join("").replace(unsafe, () => {
    if (!recoverMalformedMarkup) throw new TypeError("Unsafe prose markup");
    return "‹";
  });
  function span(start: number, end: number, s: CastSpeaker,source:SpeakerSpan["source"]="tag") {
    return Object.freeze({ start, end, source, speakerEntityId: s.entityId,
      ...(s.speakerColor && { speakerColor: s.speakerColor }) });
  }
  const artifacts:DiegeticArtifact[]=[];
  const inherited: SpeakerSpan[] = [];
  let offset = 0;
  for (const node of nodes) {
    if (node.artifact) artifacts.push({...node.artifact,offset});
    if (node.speaker) {
      const last=inherited.at(-1);
      if (last && last.end===offset && last.speakerEntityId===node.speaker.entityId) {
        inherited[inherited.length-1]=span(last.start,offset+node.text.length,node.speaker);
      } else inherited.push(span(offset,offset+node.text.length,node.speaker));
    }
    offset += node.text.length;
  }
  // A private thought cannot create physical evidence or a public message.
  // Do the check on flattened text so intervening markup cannot split a marker.
  if (artifacts.length) {
    let depth=0,next=0;
    for (const marker of proseLiteral.matchAll(/\[\[(\/?)thought/gi)) {
      while (next<artifacts.length && artifacts[next].offset<=marker.index) {
        if (depth) throw Object.assign(new TypeError("Place the artifact outside private thoughts."),{code:"invalid_artifact"});
        next++;
      }
      depth=marker[1]?Math.max(0,depth-1):depth+1;
    }
    if (depth && next<artifacts.length) throw Object.assign(new TypeError("Place the artifact outside private thoughts."),{code:"invalid_artifact"});
  }
  for (const a of artifacts) flightLog.info({area:"draft",event:"artifact.extracted",message:"Diegetic artifact extracted",
    data:{artifactId:a.artifactId,archetype:a.archetype,visibleToEntityIds:a.participants.visibleToEntityIds}});
  const byName=speakerLookup(castSpeakers,s=>[s.canonicalName,s.humanHandle,s.canonicalName.split(/\s/)[0]]
    .map(k=>k?.toLowerCase()));
  const byEntity=new Map(castSpeakers.map(s=>[s.entityId,s]));
  const speech=/\b(?:said|says|asked|asks|whispered|whispers|replied|replies|shouted|called|murmured|answered|added|continued|cried|laughed|sighed|snapped|said softly)\b/i;
  function subject(clause:string,after:boolean) {
    const phrase=(after ? clause.split(/[.!?\n“"]/u,1)[0] : clause.split(/[.!?\n”"]/u).at(-1)!).trim();
    const v=speech.exec(phrase);
    if (!v && (after || !/[:：](?:\*\*)?$/.test(phrase))) return;
    const name=(v ? phrase.slice(0,v.index).trim() || phrase.slice(v.index+v[0].length) : phrase)
      .replace(/^[\s*,:;—-]+|[\s*,:;—-]+$/g,"").toLowerCase();
    return byName(name) ?? byName(name.split(/\s+/).at(-1)!);
  }
  const spans:SpeakerSpan[]=[];
  let next=0,previousEnd=0,previous:CastSpeaker|undefined;
  for (const {start,end} of dialogue(proseLiteral)) {
    while (next<inherited.length && inherited[next].end<=start) {
      previous=byEntity.get(inherited[next].speakerEntityId);
      spans.push(inherited[next++]);
    }
    if (next<inherited.length && inherited[next].start<end) {
      previousEnd=end;
      previous=byEntity.get(inherited[next].speakerEntityId);
      continue;
    }
    const before=proseLiteral.slice(Math.max(previousEnd,start-256),start);
    const after=proseLiteral.slice(end,end+256);
    const attributed=subject(after,true) ?? subject(before,false);
    const sole=inferSoleSpeaker && castSpeakers.length===1 ? castSpeakers[0] : undefined;
    const alternate=previous && castSpeakers.length===2 && (/\n/.test(before) || !before.trim()) ?
      castSpeakers.find(s=>s.entityId!==previous!.entityId) : undefined;
    const speaker=attributed ?? sole ?? alternate;
    if (speaker) spans.push(span(start,end,speaker,attributed?"clause":sole?"sole":"alternation"));
    previous=speaker;
    previousEnd=end;
  }
  while (next<inherited.length) spans.push(inherited[next++]);
  return Object.freeze({proseLiteral,speakerSpans:Object.freeze(spans),
    ...(artifacts.length>0 && {artifacts:Object.freeze(artifacts)})});
}
export const extractProseArtifactsAndSpeakers=sanitizeProseAndExtractSpeakers;
