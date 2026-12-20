// CORE §§6.3, 13.1. Live turns and imported Chronicle beats share literal
// Markdown, hidden-subtree handling and UTF-16 speaker offsets.
import type { KernelEntity } from "./types";

export type CastSpeaker = Pick<KernelEntity, "entityId" | "canonicalName" | "humanHandle" | "speakerColor">;
export type SpeakerSpan = Readonly<{ start: number; end: number; speakerEntityId: string; speakerColor?: string }>;

type Node = { text: string; speaker?: CastSpeaker };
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
  const head = /<\s*(?:(\/)\s*)?([a-z][\w:.-]*)\b/gi;
  let offset = 0, splitAt = -1;
  for (let m; (m = head.exec(raw));) {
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
    const id = /\b(?:speaker(?:EntityId)?|entity[_-]?id|id|name)\s*=\s*["']([^"'\r\n]+)["']/i.exec(attrs)?.[1];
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

export function sanitizeProseAndExtractSpeakers(rawProse: string, castSpeakers: readonly CastSpeaker[],
  inferSoleSpeaker = true, { recoverMalformedMarkup = false }: { recoverMalformedMarkup?: boolean } = {}) {
  const nodes = proseNodes(rawProse, castSpeakers, recoverMalformedMarkup);
  // Check across leaf boundaries. Replacing only the opener in old messages
  // neither joins fragments into new tags nor shifts any UTF-16 offsets.
  const unsafe = /<(?=\s*(?:\/\s*)?(?:font|thinking|think|internal|analysis|reasoning|script|style)\b)/gi;
  const proseLiteral = nodes.map(n => n.text).join("").replace(unsafe, () => {
    if (!recoverMalformedMarkup) throw new TypeError("Unsafe prose markup");
    return "‹";
  });
  function span(start: number, end: number, s: CastSpeaker) {
    return Object.freeze({ start, end, speakerEntityId: s.entityId,
      ...(s.speakerColor && { speakerColor: s.speakerColor }) });
  }
  const inherited: SpeakerSpan[] = [];
  let offset = 0;
  for (const node of nodes) {
    if (node.speaker) inherited.push(span(offset, offset + node.text.length, node.speaker));
    offset += node.text.length;
  }
  const byPrefix = speakerLookup(castSpeakers, s => [s.canonicalName, s.humanHandle].flatMap(n =>
    n ? [n + ":", "**" + n + ":**", n + " said,"] : []));
  const spans: SpeakerSpan[] = [];
  let next = 0, line = 0, newline = proseLiteral.indexOf("\n");
  for (const { start, end } of dialogue(proseLiteral)) {
    while (next < inherited.length && inherited[next].end <= start) spans.push(inherited[next++]);
    if (next < inherited.length && inherited[next].start < end) continue;
    while (newline >= 0 && newline < start) {
      line = newline + 1;
      newline = proseLiteral.indexOf("\n", line);
    }
    while (line < start && /\s/.test(proseLiteral[line])) line++;
    const prefix = proseLiteral.slice(line, start).trimEnd();
    const speaker = prefix ? byPrefix(prefix) : inferSoleSpeaker && castSpeakers.length === 1 ? castSpeakers[0] : undefined;
    if (speaker) spans.push(span(start, end, speaker));
  }
  while (next < inherited.length) spans.push(inherited[next++]);
  return Object.freeze({ proseLiteral, speakerSpans: Object.freeze(spans) });
}
